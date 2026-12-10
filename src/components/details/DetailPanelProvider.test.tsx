import { act, cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import { startTransition, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DetailPanelProvider, { defaultPanelWidth, MODE_STORAGE_KEY, panelGeometry, useDetailPanel, WIDTH_STORAGE_KEY } from './DetailPanelProvider'
import type { DetailPanelRequest } from './DetailPanelProvider'
import { useInDialog } from './inDialog'
import { useDialogHolder } from '../dialog/dialogHolder'
import { ConfirmProvider } from '../feedback/confirm'
import { usePopoverDismiss } from '../usePopoverDismiss'
import { MOTION_MS } from '../../theme/motion'
import { installRealisticFocus, pressDown, pressLikeABrowser, pressUp } from '../../testing/realisticFocus'

// The anchoring loop is holdPosition's own unit (shell/holdPosition.test.ts); here only WHEN the
// provider asks for it matters.
vi.mock('../shell/holdPosition', () => ({ holdPosition: vi.fn(() => () => {}) }))
import { holdPosition } from '../shell/holdPosition'

/** A chart selection and its evidence, nested: `surface` says which layer both open in. The dock is the
 *  assistant's (2026-12-09 dialog surfaces spec D2); every other request is a dialog by default. */
function Harness({ surface }: { surface?: 'dialog' | 'dock' }) {
  const panel = useDetailPanel()!
  return <button type="button" onClick={() => panel.open({ id: 'chart', title: 'August spending', surface, content: <>
    <p>Selected month retained</p>
    <button type="button" onClick={() => panel.open({ id: 'metric', title: 'Living spending', surface, content: <p>Source receipt</p> })}>Open calculation</button>
  </> })}>Inspect month</button>
}

/** The assistant's shape (spec §4): a dock request that must not take the page hostage in overlay mode. */
function NonModalHarness() {
  const panel = useDetailPanel()!
  return <button type="button" onClick={() => panel.open({ id: 'assistant', title: 'Assistant', surface: 'dock', content: <p>Chat</p>, modal: false })}>Open assistant</button>
}

/** The provider's API, captured from inside it, so a test can drive it directly. */
let api: ReturnType<typeof useDetailPanel> = null
function Capture() {
  const value = useDetailPanel()
  useLayoutEffect(() => {
    api = value
  })
  return null
}
const panel = () => api!
const request = (id: string, title: string, rest: Partial<DetailPanelRequest> = {}): DetailPanelRequest =>
  ({ id, title, content: <p>{title} body</p>, ...rest })
const assistant = (rest: Partial<DetailPanelRequest> = {}) =>
  request('assistant', 'Assistant', { surface: 'dock', modal: false, content: <p>Chat</p>, ...rest })

const setViewport = (width: number) => Object.defineProperty(window, 'innerWidth', { value: width, configurable: true })
const content = () => document.querySelector('.detail-layout-content') as HTMLElement
const dialogOf = (name: string) => screen.getByRole('dialog', { name })
// The dialog's × keeps the panel's old name by default (review decision M1).
const closeOf = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: 'Close details' })
const backdrop = () => document.querySelector('.dialog-layer > .dialog-backdrop') as HTMLElement
/** A press that begins and ends on the backdrop (review decision M13). */
function pressBackdrop() {
  fireEvent.pointerDown(backdrop())
  fireEvent.click(backdrop())
}

/** Page-owned content in miniature: one element that outlives the dialog's renders, as a <Dialog>'s
 *  host does — appended again each time the entry renders on top. */
function persistentContent(html: string) {
  const host = document.createElement('div')
  host.innerHTML = html
  return { host, content: <div ref={(node) => { if (node !== null) node.appendChild(host) }} /> }
}

type PointerHost = { PointerEvent?: typeof PointerEvent }
/** jsdom ships no PointerEvent, and Testing Library then falls back to a bare Event that carries no
 *  clientX/button — the resizer reads both. A MouseEvent subclass on the DOCUMENT's window (the
 *  constructor Testing Library resolves through node.ownerDocument.defaultView) is enough. */
function withPointerEvents(run: () => void) {
  const view = document.defaultView as unknown as PointerHost
  const original = view.PointerEvent
  view.PointerEvent = class FakePointerEvent extends MouseEvent { pointerId = 1 } as unknown as typeof PointerEvent
  try {
    run()
  } finally {
    if (original === undefined) delete view.PointerEvent
    else view.PointerEvent = original
  }
}

/** jsdom has no Web Animations; the provider reads `typeof el.animate` as "this engine runs CSS
 *  animations" and only then keeps an exit ghost. Stubbing it opts a test in. */
function withAnimations(run: () => void) {
  Object.defineProperty(HTMLElement.prototype, 'animate', { value: () => ({}), configurable: true, writable: true })
  try {
    run()
  } finally {
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
  }
}

// Browser focus rules (review decision I7): focus() refuses a detached, inert or hidden element, so a
// focus RETURN behind an inert page passes here only when it would in a browser.
let restoreFocus: () => void = () => {}
beforeEach(() => {
  setViewport(1600)
  restoreFocus = installRealisticFocus()
})
// The provider persists mode and width; a test that switched to overlay must not leak into the next.
afterEach(() => { cleanup(); localStorage.clear(); api = null; restoreFocus() })

describe('coordinated detail panels', () => {
  it('replaces a surface with its evidence; Back returns to the selection; Escape pops one level, then closes', () => {
    // A dialog stack now (2026-12-09 spec §2.2 "Stacking"): only the top dialog renders, Back returns to the one below.
    render(<DetailPanelProvider><Harness /></DetailPanelProvider>)
    const trigger = screen.getByRole('button', { name: 'Inspect month' })
    trigger.focus()
    fireEvent.click(trigger)
    expect(screen.getByRole('dialog', { name: 'August spending' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open calculation' }))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByText('Source receipt')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back to August spending' }))
    expect(screen.getByText('Selected month retained')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open calculation' }))
    // Design §5.1: Escape dismisses the TOPMOST surface. The old assertion pinned whole-stack close
    // (audit F1: a reader who opened evidence from a conversation lost the conversation).
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: 'August spending' })).toBeTruthy()
    expect(screen.getByText('Selected month retained')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('the dock: resizes by keyboard and reserves page space only in dock mode', () => {
    render(<DetailPanelProvider><Harness surface="dock" /></DetailPanelProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Inspect month' }))
    const separator = screen.getByRole('separator', { name: 'Resize detail panel' })
    // clamp(400px, 26vw, 560px) at 1600 → 416 (spec §4), no longer a fixed 440.
    expect(separator.getAttribute('aria-valuenow')).toBe('416')
    fireEvent.keyDown(separator, { key: 'ArrowLeft' })
    expect(separator.getAttribute('aria-valuenow')).toBe('436')
    expect(content().style.marginInlineEnd).toBe('436px')
    fireEvent.click(screen.getByRole('button', { name: 'Over the page' }))
    expect(content().style.marginInlineEnd).toBe('0')
    expect(screen.getByRole('dialog').getAttribute('aria-modal')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Reading mode' }))
    expect(screen.getByRole('dialog').className).toContain('detail-panel-expanded')
    expect(screen.getByText('Selected month retained')).toBeTruthy()
    // Reading mode is a toggle: pressed again it returns to the mode it came from, and relabels.
    expect(screen.getByRole('button', { name: 'Exit reading mode' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Exit reading mode' }))
    expect(screen.getByRole('dialog').className).toContain('detail-panel-overlay')
  })

  it('falls back to overlay when a dock would crowd the main content; the default width follows the viewport', () => {
    expect(panelGeometry(1200, 440, 'dock')).toMatchObject({ canDock: false, mode: 'overlay', width: 440 })
    expect(panelGeometry(1600, 900, 'dock')).toMatchObject({ canDock: true, mode: 'dock', width: 670 })
    expect(defaultPanelWidth(1200)).toBe(400) // 26vw = 312 → the 400px floor
    expect(defaultPanelWidth(1600)).toBe(416)
    expect(defaultPanelWidth(2400)).toBe(560) // 26vw = 624 → the 560px ceiling
  })

  it('the dock: restores focus only after an overlay releases the inert page', () => {
    render(<DetailPanelProvider><Harness surface="dock" /></DetailPanelProvider>)
    const trigger = screen.getByRole('button', { name: 'Inspect month' })
    trigger.focus()
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('button', { name: 'Over the page' }))
    expect(content().hasAttribute('inert')).toBe(true)
    const focusedWhileInert: boolean[] = []
    const originalFocus = trigger.focus.bind(trigger)
    const focus = vi.spyOn(trigger, 'focus').mockImplementation((options) => {
      focusedWhileInert.push(content().hasAttribute('inert'))
      originalFocus(options)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
    expect(focusedWhileInert).toEqual([false])
    expect(document.activeElement).toBe(trigger)
    focus.mockRestore()
  })

  it('the dock: one chrome row — icon Back/Close, an icon mode control with tooltips, content before controls in the tab order', () => {
    render(<DetailPanelProvider><Harness surface="dock" /></DetailPanelProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Inspect month' }))
    const dialog = screen.getByRole('dialog', { name: 'August spending' })
    expect(dialog.querySelector('.detail-panel-toolbar')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Dock' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Expand reading' })).toBeNull()
    const layout = screen.getByRole('group', { name: 'Detail panel layout' })
    expect(within(layout).getAllByRole('button').map((button) => button.getAttribute('title'))).toEqual(['Beside the page', 'Over the page', 'Reading mode'])
    expect(screen.getByRole('button', { name: 'Beside the page' }).getAttribute('aria-pressed')).toBe('true')
    const close = screen.getByRole('button', { name: 'Close details' })
    // An icon-only close (2026-12-09 dialog polish D41): its own class for the red look, and a tooltip that
    // names Escape, which closes the dock too. The name is unchanged.
    expect(close.className).toBe('detail-panel-icon-button detail-panel-close')
    expect(close.getAttribute('title')).toBe('Close details · Esc')
    expect(close.getAttribute('aria-keyshortcuts')).toBe('Escape')
    expect(close.textContent).toBe('') // an icon, not the word
    // DOM order IS focus order (audit F2 measured five chrome stops before the content).
    const stops = Array.from(dialog.querySelectorAll<HTMLElement>('button, [tabindex="0"]'))
      .map((el) => el.getAttribute('aria-label') ?? el.textContent?.trim())
    expect(stops).toEqual(['Open calculation', 'Beside the page', 'Over the page', 'Reading mode', 'Close details', 'Resize detail panel'])
    fireEvent.click(screen.getByRole('button', { name: 'Open calculation' }))
    const back = screen.getByRole('button', { name: 'Back to August spending' })
    expect(back.className).toBe('detail-panel-icon-button')
    expect(back.getAttribute('title')).toBe('Back to August spending')
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
  })

  it("names Escape on the dock's × only while Escape does the same: with a level stacked, Escape steps back one (D41)", () => {
    render(<DetailPanelProvider><Harness surface="dock" /></DetailPanelProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Inspect month' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open calculation' }))
    const close = () => screen.getByRole('button', { name: 'Close details' })
    // The × still closes the whole dock; Escape would only go back to August spending.
    expect(close().getAttribute('title')).toBe('Close details')
    expect(close().hasAttribute('aria-keyshortcuts')).toBe(false)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('button', { name: 'Back to August spending' })).toBeNull()
    // One level left: Escape and the × agree again.
    expect(close().getAttribute('title')).toBe('Close details · Esc')
    expect(close().getAttribute('aria-keyshortcuts')).toBe('Escape')
  })

  it('a non-modal dock request leaves the page live: no backdrop, no aria-modal, no inert, no Tab trap; Escape still closes', () => {
    setViewport(1200) // no room to dock → overlay, where a modal request would take the page hostage
    render(<DetailPanelProvider><NonModalHarness /></DetailPanelProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Open assistant' }))
    const dialog = screen.getByRole('dialog', { name: 'Assistant' })
    expect(dialog.className).toContain('detail-panel-overlay')
    expect(dialog.getAttribute('aria-modal')).toBeNull()
    expect(document.querySelector('.detail-panel-backdrop')).toBeNull()
    expect(content().hasAttribute('inert')).toBe(false)
    // The disabled Dock option explains itself.
    const dock = screen.getByRole('button', { name: 'Beside the page' })
    expect(dock.hasAttribute('disabled')).toBe(true)
    expect(dock.getAttribute('title')).toBe('Widen the window to keep at least 720 pixels of page content beside details.')
    // Tab from the panel's last stop is NOT wrapped back into it.
    screen.getByRole('separator', { name: 'Resize detail panel' }).focus()
    const tab = createEvent.keyDown(document, { key: 'Tab' })
    fireEvent(document, tab)
    expect(tab.defaultPrevented).toBe(false)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('the dock: a modal overlay still traps Tab inside the panel', () => {
    setViewport(1200)
    render(<DetailPanelProvider><Harness surface="dock" /></DetailPanelProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Inspect month' }))
    expect(screen.getByRole('dialog').getAttribute('aria-modal')).toBe('true')
    screen.getByRole('separator', { name: 'Resize detail panel' }).focus()
    const tab = createEvent.keyDown(document, { key: 'Tab' })
    fireEvent(document, tab)
    expect(tab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open calculation' }))
  })

  it('the dock: remembers the layout mode and the dragged width across mounts — localStorage, not the server', () => {
    const first = render(<DetailPanelProvider><Harness surface="dock" /></DetailPanelProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Inspect month' }))
    // Untouched controls persist nothing: the default keeps following the viewport.
    expect(localStorage.getItem(MODE_STORAGE_KEY)).toBeNull()
    expect(localStorage.getItem(WIDTH_STORAGE_KEY)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Over the page' }))
    fireEvent.keyDown(screen.getByRole('separator', { name: 'Resize detail panel' }), { key: 'ArrowLeft' })
    expect(localStorage.getItem(MODE_STORAGE_KEY)).toBe('overlay')
    expect(localStorage.getItem(WIDTH_STORAGE_KEY)).toBe('436')
    first.unmount()
    render(<DetailPanelProvider><Harness surface="dock" /></DetailPanelProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Inspect month' }))
    expect(screen.getByRole('dialog').getAttribute('aria-modal')).toBe('true')
    expect(screen.getByRole('button', { name: 'Over the page' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('separator', { name: 'Resize detail panel' }).getAttribute('aria-valuenow')).toBe('436')
  })

  it('publishes the dock width on <html> for the assistant launcher, and 0px away from the dock', () => {
    render(<DetailPanelProvider><Harness surface="dock" /></DetailPanelProvider>)
    expect(document.documentElement.style.getPropertyValue('--dock-width')).toBe('0px')
    fireEvent.click(screen.getByRole('button', { name: 'Inspect month' }))
    expect(document.documentElement.style.getPropertyValue('--dock-width')).toBe('416px')
    fireEvent.click(screen.getByRole('button', { name: 'Over the page' }))
    expect(document.documentElement.style.getPropertyValue('--dock-width')).toBe('0px')
    fireEvent.click(screen.getByRole('button', { name: 'Beside the page' }))
    expect(document.documentElement.style.getPropertyValue('--dock-width')).toBe('416px')
    fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
    expect(document.documentElement.style.getPropertyValue('--dock-width')).toBe('0px')
  })

  it('the dock: flags the layout while the resizer has the pointer, tracks the drag, and stores the result', () => {
    withPointerEvents(() => {
      render(<DetailPanelProvider><Harness surface="dock" /></DetailPanelProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Inspect month' }))
      const separator = screen.getByRole('separator', { name: 'Resize detail panel' })
      fireEvent.pointerDown(separator, { button: 0, clientX: 800 })
      expect(content().classList.contains('is-dragging')).toBe(true)
      expect(document.querySelector('.detail-panel-layer')?.classList.contains('is-dragging')).toBe(true)
      fireEvent.pointerMove(separator, { clientX: 780 })
      expect(separator.getAttribute('aria-valuenow')).toBe('436')
      fireEvent.pointerUp(separator, {})
      expect(content().classList.contains('is-dragging')).toBe(false)
      expect(document.querySelector('.detail-panel-layer')?.classList.contains('is-dragging')).toBe(false)
      expect(localStorage.getItem(WIDTH_STORAGE_KEY)).toBe('436')
    })
  })
  it('the dock: keeps the closing panel painted as an inert ghost until its exit animation ends', () => {
    withAnimations(() => {
      render(<DetailPanelProvider><Harness surface="dock" /></DetailPanelProvider>)
      const trigger = screen.getByRole('button', { name: 'Inspect month' })
      trigger.focus()
      fireEvent.click(trigger)
      fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
      // For assistive tech, focus and the launcher the surface is already gone…
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(trigger)
      expect(document.documentElement.style.getPropertyValue('--dock-width')).toBe('0px')
      // …while the ghost fades out with the last content still in it (spec §2.2).
      const ghost = document.querySelector('.detail-panel.is-leaving') as HTMLElement
      expect(ghost).toBeTruthy()
      expect(ghost.className).toContain('detail-panel-dock')
      expect(ghost.hasAttribute('inert')).toBe(true)
      expect(ghost.getAttribute('role')).toBeNull()
      expect(ghost.closest('.detail-panel-layer')?.getAttribute('aria-hidden')).toBe('true')
      expect(ghost.textContent).toContain('Selected month retained')
      fireEvent.animationEnd(ghost)
      expect(document.querySelector('.detail-panel')).toBeNull()
    })
  })

  it('the dock: unmounts the ghost on the fallback timer when no animationend ever arrives (reduced motion)', () => {
    vi.useFakeTimers()
    try {
      withAnimations(() => {
        render(<DetailPanelProvider><Harness surface="dock" /></DetailPanelProvider>)
        fireEvent.click(screen.getByRole('button', { name: 'Inspect month' }))
        fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
        expect(document.querySelector('.detail-panel.is-leaving')).toBeTruthy()
        act(() => { vi.advanceTimersByTime(MOTION_MS.fast + 49) })
        expect(document.querySelector('.detail-panel.is-leaving')).toBeTruthy()
        act(() => { vi.advanceTimersByTime(1) })
        expect(document.querySelector('.detail-panel')).toBeNull()
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('the dock: a surface opened during the exit beat replaces the ghost instead of stacking under it', () => {
    withAnimations(() => {
      render(<DetailPanelProvider><Harness surface="dock" /></DetailPanelProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Inspect month' }))
      fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
      expect(document.querySelector('.detail-panel.is-leaving')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Inspect month' }))
      expect(document.querySelectorAll('.detail-panel')).toHaveLength(1)
      expect(document.querySelector('.detail-panel.is-leaving')).toBeNull()
      expect(screen.getByRole('dialog', { name: 'August spending' })).toBeTruthy()
    })
  })

  it('the dock: the ghost keeps the box model it was closed from', () => {
    withAnimations(() => {
      render(<DetailPanelProvider><Harness surface="dock" /></DetailPanelProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Inspect month' }))
      fireEvent.click(screen.getByRole('button', { name: 'Reading mode' }))
      fireEvent.keyDown(document, { key: 'Escape' })
      const ghost = document.querySelector('.detail-panel.is-leaving') as HTMLElement
      expect(ghost.className).toContain('detail-panel-expanded')
      // No backdrop lingers behind a ghost: the page is live the moment the stack empties.
      expect(document.querySelector('.detail-panel-backdrop')).toBeNull()
      expect(content().hasAttribute('inert')).toBe(false)
      fireEvent.animationEnd(ghost)
      expect(document.querySelector('.detail-panel')).toBeNull()
    })
  })
  it('the dock: closes instantly under reduce — no opaque ghost over the reflowed page', () => {
    // The motion block is gated on no-preference, so under reduce there is no detail-panel-out to
    // fade: an inert ghost would just sit there opaque for the fallback timer's ~170ms.
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    try {
      withAnimations(() => {
        render(<DetailPanelProvider><Harness surface="dock" /></DetailPanelProvider>)
        fireEvent.click(screen.getByRole('button', { name: 'Inspect month' }))
        fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
        expect(document.querySelector('.detail-panel')).toBeNull()
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

// 2026-12-09 dialog surfaces spec §2, §3.1: every request but the assistant's renders as a centered,
// modal dialog in a layer of its own over the page and the dock.
describe('the dialog layer', () => {
  it('renders a request as a centered dialog: a labelled section with a header and a body, in a layer under <body>', () => {
    render(<DetailPanelProvider><Capture /><p>Page</p></DetailPanelProvider>)
    act(() => panel().open(request('receipt', 'Net worth', {
      subtitle: 'As of August', content: <p>Figure</p>, actions: <button type="button">Previous</button>,
    })))
    const dialog = dialogOf('Net worth')
    expect(dialog.tagName).toBe('SECTION')
    expect([...dialog.classList]).toEqual(['dialog', 'dialog-m'])
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.getAttribute('tabindex')).toBe('-1')
    const layer = dialog.parentElement!
    expect(layer.className).toBe('dialog-layer')
    expect(layer.parentElement).toBe(document.body)
    expect(layer.querySelector(':scope > .dialog-backdrop')?.getAttribute('aria-hidden')).toBe('true')
    const header = dialog.querySelector(':scope > header.dialog-header') as HTMLElement
    expect(header.querySelector('h2.dialog-title')?.textContent).toBe('Net worth')
    expect(dialog.getAttribute('aria-labelledby')).toBe(header.querySelector('h2')?.id)
    expect(header.querySelector('.dialog-subtitle')?.textContent).toBe('As of August')
    // Header order: the title, the request's own controls, then Close — named as the panel's Close
    // always was (review decision M1), an icon whose tooltip adds the key that does the same (D41).
    expect(within(header).getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent))
      .toEqual(['Previous', 'Close details'])
    expect(closeOf(dialog).getAttribute('title')).toBe('Close details · Esc')
    expect(closeOf(dialog).textContent).toBe('')
    expect(dialog.querySelector(':scope > .dialog-body')?.textContent).toBe('Figure')
  })

  // Round 3 (the Calendar review): the calendar day's title is its date, its subtitle "{n} events".
  it('is described by its subtitle, which a screen reader reads on open; without one, by nothing', () => {
    render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
    act(() => panel().open(request('day', 'August 14', { subtitle: '3 events' })))
    const dialog = screen.getByRole('dialog', { name: 'August 14', description: '3 events' })
    expect(dialog.getAttribute('aria-describedby')).toBe(dialog.querySelector('.dialog-subtitle')?.id)
    act(() => panel().close())
    act(() => panel().open(request('receipt', 'Net worth')))
    expect(dialogOf('Net worth').hasAttribute('aria-describedby')).toBe(false)
  })

  it("leaves the subtitle's id to the live dialog: its exit copy carries no id and no reference to one", () => {
    withAnimations(() => {
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('day', 'August 14', { subtitle: '3 events' })))
      act(() => panel().close())
      const ghost = document.querySelector('.dialog.is-leaving') as HTMLElement
      expect(ghost.querySelector('.dialog-subtitle')?.textContent).toBe('3 events')
      expect(ghost.querySelector('[id]')).toBeNull()
      expect(ghost.hasAttribute('aria-describedby')).toBe(false)
      expect(ghost.hasAttribute('aria-labelledby')).toBe(false)
    })
  })

  it('names its × from the request when the request says (closeLabel)', () => {
    render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
    act(() => panel().open(request('day', 'August 14', { closeLabel: 'Close the day' })))
    const close = within(dialogOf('August 14')).getByRole('button', { name: 'Close the day' })
    expect(close.getAttribute('title')).toBe('Close the day · Esc')
  })

  // 2026-12-09 dialog polish spec §7.1–§7.2, D41: the × wears the close look (dialog.css's .dialog-close),
  // and its tooltip names Escape, which does the same. The accessible name stays the plain one.
  it("marks its × as the dialog's close: the close look's class, Escape in the tooltip and as its key, the name unchanged (D41)", () => {
    render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
    act(() => panel().open(request('receipt', 'Net worth')))
    const close = closeOf(dialogOf('Net worth'))
    expect([...close.classList]).toEqual(['dialog-icon-button', 'dialog-close', 'busy-button'])
    expect(close.getAttribute('title')).toBe('Close details · Esc')
    expect(close.getAttribute('aria-keyshortcuts')).toBe('Escape')
    expect(close.getAttribute('aria-label')).toBe('Close details')
    // The header's Back navigates: it never takes the close look.
    act(() => panel().open(request('evidence', 'Living spending')))
    const back = within(dialogOf('Living spending')).getByRole('button', { name: 'Back to Net worth' })
    expect(back.classList.contains('dialog-close')).toBe(false)
    // With a dialog below, Escape steps back to it (§4.3) while the × puts the whole layer away: the
    // tooltip names no key, and the × claims none. The dialog below, on top again, names Escape once more.
    const stackedClose = closeOf(dialogOf('Living spending'))
    expect(stackedClose.getAttribute('title')).toBe('Close details')
    expect(stackedClose.hasAttribute('aria-keyshortcuts')).toBe(false)
    expect(stackedClose.getAttribute('aria-label')).toBe('Close details')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(closeOf(dialogOf('Net worth')).getAttribute('title')).toBe('Close details · Esc')
    expect(closeOf(dialogOf('Net worth')).getAttribute('aria-keyshortcuts')).toBe('Escape')
  })

  it('never narrows the page or shows the dock chrome: no margin, no --dock-width, no mode control, no resizer', () => {
    render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
    act(() => panel().open(request('receipt', 'Net worth')))
    expect(content().style.marginInlineEnd).toBe('0')
    expect(document.documentElement.style.getPropertyValue('--dock-width')).toBe('0px')
    expect(screen.queryByRole('group', { name: 'Detail panel layout' })).toBeNull()
    expect(screen.queryByRole('separator')).toBeNull()
    expect(document.querySelector('.detail-panel')).toBeNull()
  })

  it('sizes the dialog s, m (the default) or l', () => {
    render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
    act(() => panel().open(request('small', 'Rename', { size: 's' })))
    expect(dialogOf('Rename').classList.contains('dialog-s')).toBe(true)
    act(() => panel().close())
    act(() => panel().open(request('large', 'New grant', { size: 'l' })))
    expect(dialogOf('New grant').classList.contains('dialog-l')).toBe(true)
  })

  it('tells content it sits in a dialog (useInDialog), and the page that it does not', () => {
    function Where() {
      return <span>{useInDialog() ? 'in a dialog' : 'on the page'}</span>
    }
    render(<DetailPanelProvider><Capture /><Where /></DetailPanelProvider>)
    act(() => panel().open(request('where', 'Where', { content: <Where /> })))
    expect(within(dialogOf('Where')).getByText('in a dialog')).toBeTruthy()
    expect(within(content()).getByText('on the page')).toBeTruthy()
  })

  it('keeps one API object while nothing it reports changes', () => {
    const seen = new Set<unknown>()
    function Count() {
      seen.add(useDetailPanel())
      return null
    }
    render(<DetailPanelProvider><Capture /><Count /></DetailPanelProvider>)
    act(() => panel().open(request('receipt', 'Net worth')))
    const before = seen.size
    act(() => panel().update('receipt', { title: 'Net worth, August', subtitle: 'Household' }))
    expect(dialogOf('Net worth, August')).toBeTruthy()
    expect(seen.size).toBe(before)
  })

  it('offers a hidden holder under <body> for page-owned content that waits closed', () => {
    const seen: Array<HTMLElement | null> = []
    function Peek() {
      seen.push(useDialogHolder())
      return null
    }
    const view = render(<DetailPanelProvider><Peek /></DetailPanelProvider>)
    const holder = seen[0]!
    expect(holder.parentElement).toBe(document.body)
    expect(holder.hidden).toBe(true)
    view.unmount()
    expect(holder.isConnected).toBe(false)
  })

  it('takes the page and the dock out of reach while open, and gives them back on close', () => {
    render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
    act(() => panel().open(assistant()))
    const dockLayer = document.querySelector('.detail-panel-layer') as HTMLElement
    expect(content().hasAttribute('inert')).toBe(false)
    expect(dockLayer.hasAttribute('inert')).toBe(false)
    act(() => panel().open(request('evidence', 'Living spending')))
    expect(content().hasAttribute('inert')).toBe(true)
    expect(dockLayer.hasAttribute('inert')).toBe(true)
    // The dock stays painted beneath it.
    expect(document.querySelector('.detail-panel')?.textContent).toContain('Chat')
    act(() => panel().close('evidence'))
    expect(content().hasAttribute('inert')).toBe(false)
    expect(dockLayer.hasAttribute('inert')).toBe(false)
  })

  it('lets go of the page in the close call itself, and no render before its own takes that back (decision 2)', () => {
    render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
    act(() => panel().open(request('receipt', 'Net worth')))
    expect(content().hasAttribute('inert')).toBe(true)
    act(() => {
      // A close at transition priority, so an urgent provider render can come before its own.
      startTransition(() => panel().close('receipt'))
      // Not rendered yet — and already live.
      expect(content().hasAttribute('inert')).toBe(false)
      expect(document.documentElement.style.overflow).toBe('')
      // That urgent render, still on the OLD stack (the dialog is still painted): a resize.
      setViewport(1500)
      flushSync(() => { window.dispatchEvent(new Event('resize')) })
      expect(document.querySelector('.dialog')).not.toBeNull()
      expect(content().hasAttribute('inert')).toBe(false)
      expect(document.documentElement.style.overflow).toBe('')
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(content().hasAttribute('inert')).toBe(false)
  })

  // The lock stays (2026-12-09 dialog polish D31, which replaces D7's "the page holds still"): the keyboard and touch
  // cannot scroll the page. A wheel over the dim scrolls it by script, under the lock (the frame's tests, below).
  describe('the scroll lock under a dialog, which stays: the keyboard and touch never scroll the page (D7, D31, C10)', () => {
    const root = document.documentElement
    afterEach(() => {
      root.style.overflow = ''
    })

    it('locks the document scroller while a dialog is open and pads nothing: the gutter is reserved (C10)', () => {
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('receipt', 'Net worth')))
      expect(root.style.overflow).toBe('hidden')
      expect(root.style.paddingInlineEnd).toBe('')
      act(() => panel().close('receipt'))
      expect(root.style.overflow).toBe('')
      expect(root.style.paddingInlineEnd).toBe('')
    })

    it('puts back an inline overflow that was there before, and never locks for the dock', () => {
      root.style.overflow = 'clip'
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(assistant()))
      expect(root.style.overflow).toBe('clip')
      act(() => panel().open(request('receipt', 'Net worth')))
      expect(root.style.overflow).toBe('hidden')
      act(() => panel().close())
      expect(root.style.overflow).toBe('clip')
    })

    it('lets go when the provider unmounts with a dialog open', () => {
      const view = render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('receipt', 'Net worth')))
      expect(root.style.overflow).toBe('hidden')
      view.unmount()
      expect(root.style.overflow).toBe('')
    })
  })

  describe('closing it', () => {
    it('Escape goes back one dialog when two are stacked, then closes the last; each onClose runs once', () => {
      const closed: string[] = []
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('first', 'First', { onClose: () => closed.push('first') })))
      act(() => panel().open(request('second', 'Second', { onClose: () => closed.push('second') })))
      expect(screen.getAllByRole('dialog')).toHaveLength(1)
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(dialogOf('First')).toBeTruthy()
      expect(closed).toEqual(['second'])
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(closed).toEqual(['second', 'first'])
    })

    it('holds Escape while the entry is busy — claimed, nothing closes — and honours it again after', () => {
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('card', 'New card', { busy: true })))
      // fireEvent returns false when preventDefault ran: the key is the dialog's, even while it holds.
      expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false)
      expect(dialogOf('New card')).toBeTruthy()
      act(() => panel().update('card', { busy: false }))
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('leaves an Escape a control inside already handled (a native select, a confirm question)', () => {
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('picker', 'Pick', {
        content: <input aria-label="Choice" onKeyDown={(event) => { if (event.key === 'Escape') event.preventDefault() }} />,
      })))
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Choice' }), { key: 'Escape' })
      expect(dialogOf('Pick')).toBeTruthy()
    })

    it('leaves an Escape that ends an IME composition alone — the dialog stays, and so does the dock (I-4)', () => {
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(assistant()))
      act(() => panel().open(request('form', 'New card', { content: <input aria-label="Card name" /> })))
      const field = screen.getByRole('textbox', { name: 'Card name' })
      // The key that closes the IME's candidate list, not the dialog: unclaimed, for the IME.
      expect(fireEvent.keyDown(field, { key: 'Escape', isComposing: true })).toBe(true)
      expect(dialogOf('New card')).toBeTruthy()
      fireEvent.keyDown(field, { key: 'Escape' })
      expect(screen.queryByRole('dialog', { name: 'New card' })).toBeNull()
      // The assistant's composer is the same case.
      expect(fireEvent.keyDown(document, { key: 'Escape', isComposing: true })).toBe(true)
      expect(panel().dockId).toBe('assistant')
    })

    it('closes from the backdrop one level at a time — for a press that begins and ends there only (M13)', () => {
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('first', 'First')))
      act(() => panel().open(request('second', 'Second')))
      // A press that began in the dialog (a drag out of a field that ends on the scrim): nothing.
      fireEvent.pointerDown(dialogOf('Second'))
      fireEvent.click(backdrop())
      expect(dialogOf('Second')).toBeTruthy()
      // A click with no press at all: nothing.
      fireEvent.click(backdrop())
      expect(dialogOf('Second')).toBeTruthy()
      pressBackdrop()
      expect(dialogOf('First')).toBeTruthy()
      pressBackdrop()
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    // 2026-12-09 dialog polish spec D33, replacing D6: the dim closes a form too, one level, as Escape does.
    // Busy still holds it, and a dialog that says it must never close this way is still heard (none does).
    it('closes a form from the backdrop like any dialog (D33); never while busy, nor one that says it must not', () => {
      const closed: string[] = []
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('form', 'New card', { content: <input aria-label="Card name" />, onClose: () => closed.push('form') })))
      pressBackdrop()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(closed).toEqual(['form'])
      // Rendered without a ConfirmProvider: a question asked here would throw.
      act(() => panel().open(request('saving', 'Saving', { busy: true, unsaved: true })))
      pressBackdrop()
      expect(dialogOf('Saving')).toBeTruthy()
      act(() => panel().close())
      act(() => panel().open(request('pinned', 'Pinned', { closeOnBackdrop: false })))
      pressBackdrop()
      expect(dialogOf('Pinned')).toBeTruthy()
    })

    // 2026-12-09 dialog polish spec §4.1: a press outside an anchored popover in a dialog — a reward condition,
    // closed by usePopoverDismiss — closes the popover, as Escape does, and nothing more. The layer reads the open
    // popover as the press begins: its handler on <body> runs before the popover's own, on the document.
    /** RewardCondition's shape: a trigger in the dialog, its surface portaled to <body>. */
    function RewardPopover() {
      const [open, setOpen] = useState(false)
      const triggerRef = useRef<HTMLButtonElement>(null)
      const surfaceRef = useRef<HTMLDivElement>(null)
      const close = useCallback(() => setOpen(false), [])
      usePopoverDismiss(open, close, triggerRef, surfaceRef)
      return <>
        <button ref={triggerRef} type="button" aria-expanded={open} onClick={() => setOpen((was) => !was)}>Reward condition</button>
        {open && createPortal(<div ref={surfaceRef} className="reward-condition-popover">3% back on groceries</div>, document.body)}
      </>
    }

    it('a press on the dim with a popover open in the dialog closes the popover only — and so does one on the ×', () => {
      const closed: string[] = []
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('card', 'Edit card', { content: <RewardPopover />, onClose: () => closed.push('card') })))
      const condition = () => screen.queryByText('3% back on groceries')
      const openIt = () => fireEvent.click(screen.getByRole('button', { name: 'Reward condition' }))
      openIt()
      expect(condition()).toBeTruthy()
      // pointerdown, mousedown, pointerup, mouseup, click: the browser's order.
      pressLikeABrowser(backdrop())
      expect(condition()).toBeNull()
      expect(dialogOf('Edit card')).toBeTruthy()
      openIt()
      pressLikeABrowser(closeOf(dialogOf('Edit card')))
      expect(condition()).toBeNull()
      expect(dialogOf('Edit card')).toBeTruthy()
      expect(closed).toEqual([])
      // The popover gone, a press on the dim is the reader's word again.
      pressLikeABrowser(backdrop())
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(closed).toEqual(['card'])
    })

    // The popover moves no caret as it closes: were the ×'s mousedown cancelled as an answer's is, the caret would
    // fall to <body>, out of the dialog.
    it("a press on the × that only closes a popover keeps its mousedown's default: the caret goes to the ×", () => {
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('card', 'Edit card', { content: <RewardPopover /> })))
      fireEvent.click(screen.getByRole('button', { name: 'Reward condition' }))
      expect(screen.queryByText('3% back on groceries')).toBeTruthy()
      const x = closeOf(dialogOf('Edit card'))
      fireEvent.pointerDown(x)
      expect(fireEvent.mouseDown(x)).toBe(true)
      fireEvent.click(x, { detail: 1 })
      expect(screen.queryByText('3% back on groceries')).toBeNull()
      expect(dialogOf('Edit card')).toBeTruthy()
    })

    // Round 3 (the Calendar review): a press on the scrim moves no caret. A browser's mousedown on what cannot
    // take the caret puts it on <body>: out of a form's field, and out of the dialog layer, so the next
    // Escape reached a calendar popover under the dialog as well, and both closed. The dim closes forms now
    // (D33); a page that declines the close keeps its dialog, and the caret stays in its field.
    it("keeps the caret where it was through a press on the backdrop: in the field of a dialog its page keeps open (D33)", () => {
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('form', 'Your figure', { controlled: true, onClose: () => {}, content: <input aria-label="Figure" /> })))
      const field = screen.getByRole('textbox', { name: 'Figure' })
      field.focus()
      pressLikeABrowser(backdrop())
      expect(document.activeElement).toBe(field)
      expect(dialogOf('Your figure')).toBeTruthy()
      // So the next Escape starts in the dialog layer, where a popover under the dialog sees it is not its own.
      const fromLayer: boolean[] = []
      const popover = (event: KeyboardEvent) => {
        fromLayer.push(event.composedPath().some((node) => node instanceof Element && node.classList.contains('dialog-layer')))
      }
      document.addEventListener('keydown', popover, true)
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' })
      document.removeEventListener('keydown', popover, true)
      expect(fromLayer).toEqual([true])
    })

    it('still closes a dialog that takes the backdrop, on the click, and hands the caret to returnTo', () => {
      render(<DetailPanelProvider><Capture /><button type="button">Net worth row</button></DetailPanelProvider>)
      const row = screen.getByRole('button', { name: 'Net worth row' })
      act(() => panel().open(request('receipt', 'Net worth', { returnTo: row })))
      pressLikeABrowser(backdrop())
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(row)
    })

    it('Close (×) puts every dialog away, top first, and leaves the dock', () => {
      const closed: string[] = []
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(assistant()))
      act(() => panel().open(request('first', 'First', { onClose: () => closed.push('first') })))
      act(() => panel().open(request('second', 'Second', { onClose: () => closed.push('second') })))
      fireEvent.click(closeOf(dialogOf('Second')))
      expect(document.querySelector('.dialog')).toBeNull()
      expect(closed).toEqual(['second', 'first'])
      expect(screen.getByRole('dialog', { name: 'Assistant' }).className).toContain('detail-panel')
      expect(panel().dockId).toBe('assistant')
    })

    it('close() with no id closes the dialog layer only, top first — with no dialog open it leaves the dock alone (I3)', () => {
      const closed: string[] = []
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(assistant({ onClose: () => closed.push('assistant') })))
      act(() => panel().open(request('first', 'First', { onClose: () => closed.push('first') })))
      act(() => panel().open(request('second', 'Second', { onClose: () => closed.push('second') })))
      act(() => panel().close())
      expect(closed).toEqual(['second', 'first'])
      expect(panel().dialogOpen).toBe(false)
      act(() => panel().close())
      expect(closed).toEqual(['second', 'first'])
      expect(panel().dockId).toBe('assistant')
      // The dock closes by its id.
      act(() => panel().close('assistant'))
      expect(panel().dockId).toBeNull()
      expect(closed).toEqual(['second', 'first', 'assistant'])
    })

    it('quiets Close and Back while the entry is busy, the house way: aria-disabled, the press swallowed, never disabled', () => {
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('first', 'First')))
      act(() => panel().open(request('second', 'Second', { busy: true })))
      const dialog = dialogOf('Second')
      const close = closeOf(dialog)
      const back = within(dialog).getByRole('button', { name: 'Back to First' })
      for (const button of [close, back]) {
        expect(button.getAttribute('aria-disabled')).toBe('true')
        expect((button as HTMLButtonElement).disabled).toBe(false)
        fireEvent.click(button)
        expect(dialogOf('Second')).toBeTruthy()
      }
      act(() => panel().update('second', { busy: false }))
      expect(closeOf(dialogOf('Second')).getAttribute('aria-disabled')).toBeNull()
      fireEvent.click(within(dialogOf('Second')).getByRole('button', { name: 'Back to First' }))
      expect(dialogOf('First')).toBeTruthy()
    })

    it('reopening an entry below the top returns to it: every entry above is put away, each onClose running, top first (I3)', () => {
      const closed: string[] = []
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('first', 'First')))
      act(() => panel().open(request('second', 'Second', { onClose: () => closed.push('second') })))
      // A page-owned entry whose page answers at once, as a <Dialog>'s does: open false, closed by id.
      act(() => panel().open(request('third', 'Third', { controlled: true, onClose: () => { closed.push('third'); panel().close('third') } })))
      act(() => panel().open(request('first', 'First again')))
      expect(dialogOf('First again')).toBeTruthy()
      expect(screen.queryByRole('button', { name: /^Back to / })).toBeNull()
      expect(closed).toEqual(['third', 'second'])
    })

    it('reopening an entry below asks a page-owned entry above it, and keeps it over it until its page lets go (M-4, I5)', () => {
      const closed: string[] = []
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('first', 'First')))
      act(() => panel().open(request('form', 'New card', { controlled: true, onClose: () => closed.push('form') })))
      act(() => panel().open(request('receipt', 'Receipt', { onClose: () => closed.push('receipt') })))
      act(() => panel().open(request('first', 'First again')))
      // Asked, top first; the provider-owned receipt is gone, the declining form stays — over the reopened entry.
      expect(closed).toEqual(['receipt', 'form'])
      const form = dialogOf('New card')
      expect(within(form).getByRole('button', { name: 'Back to First again' })).toBeTruthy()
      // Its page lets go: the reopened entry is on top.
      act(() => panel().close('form'))
      expect(dialogOf('First again')).toBeTruthy()
      expect(screen.queryByRole('button', { name: /^Back to / })).toBeNull()
      expect(closed).toEqual(['receipt', 'form'])
    })
  })

  // 2026-12-09 dialog polish spec §4.2, D34–D35: a reader's close — ×, Escape, the dim, the header's Back —
  // of a dialog its page calls unsaved asks "Discard your changes?" beside the ×. The question is the app's
  // confirm bubble, so these tests render the ConfirmProvider the app has above the provider (App.tsx).
  describe('the discard question (D35)', () => {
    const question = () => screen.queryByRole('alertdialog', { name: 'Discard your changes?' })
    const keepEditing = () => fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    const discard = () => fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    /** The answer lands through a promise. */
    const answered = () => act(async () => {})
    const renderAsking = () => render(<ConfirmProvider><DetailPanelProvider><Capture /></DetailPanelProvider></ConfirmProvider>)
    const form = (rest: Partial<DetailPanelRequest> = {}) =>
      request('form', 'Edit card', { unsaved: true, content: <input aria-label="Card name" />, ...rest })
    const field = () => screen.getByRole('textbox', { name: 'Card name' })

    it('closes at once, asking nothing, when nothing typed would be lost — ×, Escape and the dim alike', () => {
      renderAsking()
      const ways: Array<[string, () => void]> = [
        ['×', () => fireEvent.click(closeOf(dialogOf('Edit card')))],
        ['Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
        ['the dim', () => pressBackdrop()],
      ]
      for (const [way, close] of ways) {
        act(() => panel().open(form({ unsaved: false })))
        close()
        expect(screen.queryByRole('dialog'), way).toBeNull()
        expect(question(), way).toBeNull()
      }
    })

    it('asks beside the × before Escape puts an unsaved dialog away; Discard closes it, its onClose running', async () => {
      const closed: string[] = []
      renderAsking()
      act(() => panel().open(form({ onClose: () => closed.push('form') })))
      // The × stands at (872, 40)–(900, 68); the bubble opens under it, right edges aligned (confirmPlacement).
      closeOf(dialogOf('Edit card')).getBoundingClientRect = () =>
        ({ top: 40, bottom: 68, left: 872, right: 900, width: 28, height: 28, x: 872, y: 40, toJSON: () => ({}) }) as DOMRect
      field().focus()
      fireEvent.keyDown(field(), { key: 'Escape' })
      const bubble = question() as HTMLElement
      expect(bubble).toBeTruthy()
      expect([bubble.style.top, bubble.style.left]).toEqual(['74px', '900px'])
      expect(dialogOf('Edit card')).toBeTruthy()
      expect(closed).toEqual([])
      // Keep editing is the safe answer, under the caret; Discard is the danger one.
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep editing' }))
      expect(screen.getByRole('button', { name: 'Discard' }).classList.contains('danger-button')).toBe(true)
      discard()
      await answered()
      expect(question()).toBeNull()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(closed).toEqual(['form'])
    })

    it('Keep editing closes nothing and hands the caret back to the field it was in', async () => {
      const closed: string[] = []
      renderAsking()
      act(() => panel().open(form({ onClose: () => closed.push('form') })))
      const dialog = dialogOf('Edit card')
      field().focus()
      fireEvent.keyDown(field(), { key: 'Escape' })
      keepEditing()
      await answered()
      expect(question()).toBeNull()
      expect(dialogOf('Edit card')).toBe(dialog)
      expect(closed).toEqual([])
      expect(document.activeElement).toBe(field())
    })

    it('Escape answers Keep editing, and so does a press on the dim — which closes nothing', async () => {
      const closed: string[] = []
      renderAsking()
      act(() => panel().open(form({ onClose: () => closed.push('form') })))
      field().focus()
      // A press on the ×, as a browser makes it: its mousedown puts the caret on the × — Keep editing still
      // hands it back to the field, the last place it stood in the dialog's body.
      pressLikeABrowser(closeOf(dialogOf('Edit card')))
      expect(question()).toBeTruthy()
      // The question claims Escape first: the dialog never hears it.
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' })
      await answered()
      expect(question()).toBeNull()
      expect(dialogOf('Edit card')).toBeTruthy()
      expect(document.activeElement).toBe(field())
      // A press that begins and ends on the dim while it asks is the question's answer, never a press on the
      // dim — not even once the answer has landed, which a browser lets happen between the press's halves.
      pressLikeABrowser(closeOf(dialogOf('Edit card')))
      expect(question()).toBeTruthy()
      pressDown(backdrop())
      await answered()
      expect(question()).toBeNull()
      pressUp(backdrop())
      await answered()
      expect(question()).toBeNull()
      expect(dialogOf('Edit card')).toBeTruthy()
      expect(closed).toEqual([])
      expect(document.activeElement).toBe(field())
      // The next press on the dim is the reader's again: it asks.
      pressBackdrop()
      expect(question()).toBeTruthy()
    })

    it('hands the caret back to the field for a keyboard reader too, who Tabbed to the × and pressed Enter', async () => {
      renderAsking()
      act(() => panel().open(form()))
      field().focus()
      closeOf(dialogOf('Edit card')).focus()
      fireEvent.click(closeOf(dialogOf('Edit card')))
      keepEditing()
      await answered()
      expect(dialogOf('Edit card')).toBeTruthy()
      expect(document.activeElement).toBe(field())
    })

    it('asks one question at a time: the × pressed while it asks does nothing more', async () => {
      renderAsking()
      act(() => panel().open(form()))
      fireEvent.keyDown(document, { key: 'Escape' })
      fireEvent.click(closeOf(dialogOf('Edit card')))
      expect(screen.getAllByRole('alertdialog')).toHaveLength(1)
      discard()
      await answered()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(question()).toBeNull()
    })

    it('× asks once for the whole layer when any dialog in it is unsaved; Escape heeds the top one only', async () => {
      const closed: string[] = []
      renderAsking()
      act(() => panel().open(form({ onClose: () => closed.push('form') })))
      act(() => panel().open(request('receipt', 'Receipt', { onClose: () => closed.push('receipt') })))
      // One level, off a dialog that loses nothing: no question, though the one below is unsaved.
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(question()).toBeNull()
      expect(dialogOf('Edit card')).toBeTruthy()
      act(() => panel().open(request('receipt', 'Receipt', { onClose: () => closed.push('receipt') })))
      fireEvent.click(closeOf(dialogOf('Receipt')))
      expect(screen.getAllByRole('alertdialog')).toHaveLength(1)
      expect(closed).toEqual(['receipt'])
      discard()
      await answered()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(closed).toEqual(['receipt', 'receipt', 'form'])
    })

    it("asks before the header's Back steps off an unsaved dialog, as Escape does", async () => {
      renderAsking()
      act(() => panel().open(request('day', 'August 14')))
      act(() => panel().open(form()))
      const back = () => within(dialogOf('Edit card')).getByRole('button', { name: 'Back to August 14' })
      fireEvent.click(back())
      expect(question()).toBeTruthy()
      keepEditing()
      await answered()
      expect(dialogOf('Edit card')).toBeTruthy()
      fireEvent.click(back())
      discard()
      await answered()
      expect(dialogOf('August 14')).toBeTruthy()
    })

    // The halves in a browser's order: the pointerdown answers, the answer's caret lands in a microtask, and only then
    // the mousedown's default would move the caret onto the button pressed.
    it('a press on the × or ‹ that answers the question moves no caret: it stays on Keep editing, or in the field', async () => {
      renderAsking()
      act(() => panel().open(request('day', 'August 14')))
      act(() => panel().open(form()))
      const x = () => closeOf(dialogOf('Edit card'))
      const back = () => within(dialogOf('Edit card')).getByRole('button', { name: 'Back to August 14' })
      const press = async (target: HTMLElement) => {
        fireEvent.pointerDown(target)
        await answered()
        if (fireEvent.mouseDown(target)) target.focus()
      }
      // The × is the question's anchor: a press on it leaves the question open, its caret on Keep editing.
      field().focus()
      fireEvent.keyDown(field(), { key: 'Escape' })
      const keep = screen.getByRole('button', { name: 'Keep editing' })
      expect(document.activeElement).toBe(keep)
      await press(x())
      expect(question()).toBeTruthy()
      expect(document.activeElement).toBe(keep)
      fireEvent.click(x(), { detail: 1 })
      keepEditing()
      await answered()
      // The ‹ answers Keep editing on its pointerdown: the caret goes back to the field, and stays there.
      fireEvent.keyDown(field(), { key: 'Escape' })
      await press(back())
      expect(question()).toBeNull()
      expect(document.activeElement).toBe(field())
      // A press that answers nothing moves the caret as ever.
      fireEvent.pointerDown(x())
      expect(fireEvent.mouseDown(x())).toBe(true)
    })

    it("the header's Back pressed while it asks is the answer and nothing more: no second question on its click", async () => {
      const closed: string[] = []
      renderAsking()
      act(() => panel().open(request('day', 'August 14')))
      act(() => panel().open(form({ onClose: () => closed.push('form') })))
      const back = () => within(dialogOf('Edit card')).getByRole('button', { name: 'Back to August 14' })
      pressLikeABrowser(back())
      expect(question()).toBeTruthy()
      // The press's halves as a browser runs them: its pointerdown answers Keep editing, the answer lands
      // between, and its click must not ask again — the bubble would vanish and come straight back.
      pressDown(back())
      await answered()
      expect(question()).toBeNull()
      pressUp(back())
      await answered()
      expect(question()).toBeNull()
      expect(dialogOf('Edit card')).toBeTruthy()
      expect(closed).toEqual([])
      // The next press is the reader's word again, and so is a keyboard's click (Enter on the ‹).
      pressLikeABrowser(back())
      expect(question()).toBeTruthy()
      keepEditing()
      await answered()
      fireEvent.click(back())
      expect(question()).toBeTruthy()
    })

    it('a press on the dim of an unsaved form asks first: the caret stays in its field until the question takes it', async () => {
      renderAsking()
      act(() => panel().open(form()))
      field().focus()
      fireEvent.pointerDown(backdrop())
      // The browser's mousedown is cancelled: the field keeps the caret through the press.
      expect(fireEvent.mouseDown(backdrop())).toBe(false)
      expect(document.activeElement).toBe(field())
      fireEvent.mouseUp(backdrop())
      fireEvent.click(backdrop())
      expect(question()).toBeTruthy()
      expect(dialogOf('Edit card')).toBeTruthy()
      keepEditing()
      await answered()
      expect(document.activeElement).toBe(field())
    })

    it('never asks while the dialog is busy: × and Back stay quiet, the dim does nothing, Escape is claimed (§4.4)', () => {
      renderAsking()
      act(() => panel().open(request('day', 'August 14')))
      act(() => panel().open(form({ busy: true })))
      fireEvent.click(closeOf(dialogOf('Edit card')))
      fireEvent.click(within(dialogOf('Edit card')).getByRole('button', { name: 'Back to August 14' }))
      pressBackdrop()
      expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false)
      expect(question()).toBeNull()
      expect(dialogOf('Edit card')).toBeTruthy()
      // Its save done, the reader's word asks again.
      act(() => panel().update('form', { busy: false }))
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(question()).toBeTruthy()
    })

    it('lets the question go with its dialog when the page closes it meanwhile, and the next close asks afresh', async () => {
      renderAsking()
      act(() => panel().open(form()))
      fireEvent.keyDown(document, { key: 'Escape' })
      act(() => panel().close('form'))
      await answered()
      expect(question()).toBeNull()
      act(() => panel().open(form()))
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(question()).toBeTruthy()
    })

    // §4.2: "Explain selection" opens the dock from inside a dialog. Opening the dock puts the dialogs
    // away, and never through the question, even over one its page calls unsaved.
    it('asks nothing when the dock opens over an unsaved dialog: the dialog goes, its onClose running (§4.2)', () => {
      const closed: string[] = []
      renderAsking()
      act(() => panel().open(form({ onClose: () => closed.push('form') })))
      act(() => panel().open(assistant()))
      expect(question()).toBeNull()
      expect(screen.queryByRole('dialog', { name: 'Edit card' })).toBeNull()
      expect(closed).toEqual(['form'])
      expect(screen.getByRole('dialog', { name: 'Assistant' }).className).toContain('detail-panel')
    })

    // §8.2: a link in the guide's companion, live above the dim, closes the dialogs before it navigates — at the
    // reader's word, as the × does — and navigates only once they have closed.
    it('closes the layer for a reader outside it as the × does, then runs what it was for: never after Keep editing, never while busy (§8.2)', async () => {
      const ran: string[] = []
      renderAsking()
      // No dialog open: at once.
      act(() => panel().closeDialogsForReader(() => ran.push('no dialog')))
      expect(ran).toEqual(['no dialog'])
      // A busy dialog holds it, as it holds its ×: nothing asks, nothing closes, nothing runs.
      act(() => panel().open(form({ busy: true, onClose: () => ran.push('form closed') })))
      act(() => panel().closeDialogsForReader(() => ran.push('busy')))
      expect(question()).toBeNull()
      expect(dialogOf('Edit card')).toBeTruthy()
      // Its save done, it asks beside the × — for the whole layer, though the unsaved dialog is not on top.
      act(() => panel().update('form', { busy: false }))
      act(() => panel().open(request('receipt', 'Receipt', { onClose: () => ran.push('receipt closed') })))
      act(() => panel().closeDialogsForReader(() => ran.push('then')))
      expect(question()).toBeTruthy()
      keepEditing()
      await answered()
      expect(dialogOf('Receipt')).toBeTruthy()
      expect(ran).toEqual(['no dialog'])
      // Discard: every dialog goes, top first, and then what it was for runs.
      act(() => panel().closeDialogsForReader(() => ran.push('then')))
      discard()
      await answered()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(ran).toEqual(['no dialog', 'receipt closed', 'form closed', 'then'])
    })

    it('asks nothing for a programmatic close: back(), close() and a page closing its own dialog by id', () => {
      // Rendered bare: a question asked here would throw (no ConfirmProvider).
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('day', 'August 14')))
      act(() => panel().open(form()))
      act(() => panel().back())
      expect(dialogOf('August 14')).toBeTruthy()
      act(() => panel().open(form()))
      act(() => panel().close('form'))
      expect(dialogOf('August 14')).toBeTruthy()
      act(() => panel().open(form()))
      act(() => panel().close())
      expect(screen.queryByRole('dialog')).toBeNull()
    })
  })

  // Review decision I5: a <Dialog>'s entry belongs to its page.
  describe('a page-owned entry (controlled)', () => {
    it('×, Escape, the backdrop, close() and Back only ask: onClose runs, and the dialog stays — the very same element', () => {
      const asked: string[] = []
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('form', 'New card', { controlled: true, onClose: () => asked.push('form') })))
      const section = dialogOf('New card')
      fireEvent.click(closeOf(section))
      fireEvent.keyDown(document, { key: 'Escape' })
      pressBackdrop()
      act(() => panel().close())
      expect(asked).toEqual(['form', 'form', 'form', 'form'])
      // A cancel the page declines stays open without a flicker: nothing re-rendered it away.
      expect(dialogOf('New card')).toBe(section)
      act(() => panel().open(request('receipt', 'Receipt', { controlled: true, onClose: () => asked.push('receipt') })))
      fireEvent.click(within(dialogOf('Receipt')).getByRole('button', { name: 'Back to New card' }))
      expect(asked.at(-1)).toBe('receipt')
      expect(dialogOf('Receipt')).toBeTruthy()
    })

    it('leaves when its page closes it by id — without an onClose, which is for the provider closes', () => {
      const asked: string[] = []
      render(<DetailPanelProvider><Capture /><button type="button">Add card</button></DetailPanelProvider>)
      const slot = screen.getByRole('button', { name: 'Add card' })
      slot.focus()
      act(() => panel().open(request('form', 'New card', { controlled: true, onClose: () => asked.push('form') })))
      act(() => panel().close('form'))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(asked).toEqual([])
      expect(document.activeElement).toBe(slot)
    })

    it('is asked, and stays over the dock, when the dock opens; a provider-owned one goes', () => {
      const asked: string[] = []
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('form', 'New card', { controlled: true, onClose: () => asked.push('form') })))
      act(() => panel().open(request('receipt', 'Receipt', { onClose: () => asked.push('receipt') })))
      act(() => panel().open(assistant()))
      expect(asked).toEqual(['receipt', 'form'])
      expect(dialogOf('New card')).toBeTruthy()
      expect(panel().dockId).toBe('assistant')
      expect(panel().activeId).toBe('form')
      expect((document.querySelector('.detail-panel-layer') as HTMLElement).hasAttribute('inert')).toBe(true)
      act(() => panel().close('form'))
      expect(panel().dialogOpen).toBe(false)
      expect((document.querySelector('.detail-panel-layer') as HTMLElement).hasAttribute('inert')).toBe(false)
    })

    it('fades a copy of the dialog the reader closed, not the page-owned one uncovered on the way out', () => {
      withAnimations(() => {
        render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
        // The page answers at once, as a <Dialog>'s page does: open false, so the entry closes by id.
        act(() => panel().open(request('form', 'New card', { controlled: true, onClose: () => panel().close('form') })))
        act(() => panel().open(request('receipt', 'Receipt')))
        fireEvent.click(closeOf(dialogOf('Receipt')))
        expect(screen.queryByRole('dialog')).toBeNull()
        const ghost = document.querySelector('.dialog.is-leaving') as HTMLElement
        expect(ghost.textContent).toContain('Receipt')
        expect(ghost.textContent).not.toContain('New card')
      })
    })
  })

  describe('focus', () => {
    it('focuses the dialog itself on open, and returns focus to the trigger on close', () => {
      render(<DetailPanelProvider><Capture /><button type="button">Trigger</button></DetailPanelProvider>)
      const trigger = screen.getByRole('button', { name: 'Trigger' })
      trigger.focus()
      act(() => panel().open(request('receipt', 'Net worth', { content: <button type="button">Inside</button> })))
      expect(document.activeElement).toBe(dialogOf('Net worth'))
      fireEvent.click(closeOf(dialogOf('Net worth')))
      expect(document.activeElement).toBe(trigger)
    })

    it('leaves the caret where content already put it on open (4a)', () => {
      function Field() {
        const ref = useRef<HTMLInputElement>(null)
        useLayoutEffect(() => ref.current?.focus(), [])
        return <input ref={ref} aria-label="Amount" />
      }
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('form', 'New card', { content: <Field /> })))
      expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Amount' }))
    })

    it('never takes the caret back from what the page focused after the dialog opened', () => {
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('form', 'New card', { content: <input aria-label="Amount" /> })))
      const field = screen.getByRole('textbox', { name: 'Amount' })
      field.focus()
      act(() => panel().update('form', { subtitle: 'Draft kept' }))
      expect(document.activeElement).toBe(field)
    })

    it('returns focus to a named landmark rather than the trigger when the request says so', () => {
      render(<DetailPanelProvider><Capture /><button type="button">Trigger</button><button type="button">Landmark</button></DetailPanelProvider>)
      screen.getByRole('button', { name: 'Trigger' }).focus()
      act(() => panel().open(request('receipt', 'Net worth', { returnTo: screen.getByRole('button', { name: 'Landmark' }) })))
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Landmark' }))
    })

    it('asks a returnTo getter where the caret goes as the dialog leaves, not as it opens; a null answer falls back to the trigger (I-2)', () => {
      let target: HTMLElement | null = null
      render(<DetailPanelProvider><Capture /><button type="button">Trigger</button><button type="button">Landmark</button></DetailPanelProvider>)
      const trigger = screen.getByRole('button', { name: 'Trigger' })
      trigger.focus()
      act(() => panel().open(request('receipt', 'Net worth', { returnTo: () => target })))
      // Named only after the dialog opened.
      target = screen.getByRole('button', { name: 'Landmark' })
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(document.activeElement).toBe(target)
      // A getter with no answer: the element focused when the dialog opened, as without one.
      target = null
      trigger.focus()
      act(() => panel().open(request('receipt', 'Net worth', { returnTo: () => target })))
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(document.activeElement).toBe(trigger)
    })

    it('gives the page back before onClose runs, so a page that moves focus there keeps it', () => {
      let inertAtClose: boolean | null = null
      render(<DetailPanelProvider><Capture /><button type="button">Trigger</button><button type="button">Saved row</button></DetailPanelProvider>)
      screen.getByRole('button', { name: 'Trigger' }).focus()
      act(() => panel().open(request('edit', 'Edit card', {
        onClose: () => {
          inertAtClose = content().hasAttribute('inert')
          screen.getByRole('button', { name: 'Saved row' }).focus()
        },
      })))
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(inertAtClose).toBe(false)
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Saved row' }))
    })

    it('Back hands the caret to what opened the closed dialog, when the dialog below still holds it (I1)', () => {
      const page = persistentContent('<button type="button">Open receipt</button>')
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('form', 'New card', { content: page.content })))
      const opener = page.host.querySelector('button') as HTMLElement
      opener.focus()
      act(() => panel().open(request('receipt', 'Receipt')))
      expect(document.activeElement).toBe(dialogOf('Receipt'))
      fireEvent.click(within(dialogOf('Receipt')).getByRole('button', { name: 'Back to New card' }))
      expect(document.activeElement).toBe(opener)
    })

    it('Back focuses the dialog it returns to when what opened the closed one is gone', () => {
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('first', 'First')))
      act(() => panel().open(request('second', 'Second')))
      expect(document.activeElement).toBe(dialogOf('Second'))
      fireEvent.click(within(dialogOf('Second')).getByRole('button', { name: 'Back to First' }))
      expect(document.activeElement).toBe(dialogOf('First'))
    })

    it('traps Tab over the stops Tab really makes — one per radio group — wrapping both ways (M8)', () => {
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('form', 'Filing status', {
        content: <><button type="button">One</button>
          <input type="radio" name="status" aria-label="Single" />
          <input type="radio" name="status" aria-label="Joint" defaultChecked />
          <span tabIndex={-1}>Not a stop</span></>,
      })))
      const dialog = dialogOf('Filing status')
      const close = closeOf(dialog)
      const joint = screen.getByRole('radio', { name: 'Joint' })
      joint.focus()
      const forward = createEvent.keyDown(document, { key: 'Tab' })
      fireEvent(document, forward)
      expect(forward.defaultPrevented).toBe(true)
      expect(document.activeElement).toBe(close)
      const backward = createEvent.keyDown(document, { key: 'Tab', shiftKey: true })
      fireEvent(document, backward)
      expect(backward.defaultPrevented).toBe(true)
      expect(document.activeElement).toBe(joint)
      // From the dialog itself (where it puts the caret on open), Shift+Tab wraps to the last stop.
      dialog.focus()
      fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
      expect(document.activeElement).toBe(joint)
      // A caret that fell to <body> is pulled back in.
      joint.blur()
      expect(document.activeElement).toBe(document.body)
      fireEvent.keyDown(document, { key: 'Tab' })
      expect(document.activeElement).toBe(close)
    })

    it('leaves Tab alone while a live surface outside holds the caret — a confirm question asked from the dialog', () => {
      render(<><DetailPanelProvider><Capture /></DetailPanelProvider><button type="button">Cancel question</button></>)
      act(() => panel().open(request('form', 'New card', { content: <button type="button">Delete</button> })))
      screen.getByRole('button', { name: 'Cancel question' }).focus()
      const tab = createEvent.keyDown(document, { key: 'Tab' })
      fireEvent(document, tab)
      expect(tab.defaultPrevented).toBe(false)
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel question' }))
    })
  })

  describe('beside the dock (one stack, two layers)', () => {
    function Chat() {
      const details = useDetailPanel()!
      return <button type="button" onClick={() => details.open(request('assistant-metric:x', 'Living spending'))}>Inspect Living spending</button>
    }

    it('opening the dock puts every dialog away first, running each onClose, and the dock takes the caret', () => {
      const closed: string[] = []
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('selection', 'August', { onClose: () => closed.push('selection') })))
      expect(panel().dialogOpen).toBe(true)
      expect(panel().activeId).toBe('selection')
      act(() => panel().open(assistant()))
      expect(closed).toEqual(['selection'])
      expect(document.querySelector('.dialog')).toBeNull()
      expect(panel().dialogOpen).toBe(false)
      expect(panel().dockId).toBe('assistant')
      expect(panel().activeId).toBe('assistant')
      expect(content().hasAttribute('inert')).toBe(false)
      expect(document.activeElement).toBe(screen.getByRole('dialog', { name: 'Assistant' }))
    })

    it('reopening the dock that is already open puts the dialogs over it away and hands the caret back to the link that opened them (I1)', () => {
      const closed: string[] = []
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(assistant({ content: <Chat /> })))
      const link = screen.getByRole('button', { name: 'Inspect Living spending' })
      link.focus()
      fireEvent.click(link)
      act(() => panel().update('assistant-metric:x', { onClose: () => closed.push('evidence') }))
      act(() => panel().open(assistant({ content: <Chat /> })))
      expect(closed).toEqual(['evidence'])
      expect(document.querySelector('.dialog')).toBeNull()
      expect(panel().dockId).toBe('assistant')
      expect(document.activeElement).toBe(link)
    })

    it('names the top dialog as active over the dock; Escape closes the dialog first, then the dock', () => {
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(assistant()))
      expect(panel().activeId).toBe('assistant')
      act(() => panel().open(request('evidence', 'Living spending')))
      expect(panel().activeId).toBe('evidence')
      expect(panel().dockId).toBe('assistant')
      expect(panel().dialogOpen).toBe(true)
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(document.querySelector('.dialog')).toBeNull()
      expect(panel().activeId).toBe('assistant')
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(panel().dockId).toBeNull()
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('returns focus from an evidence dialog to the link in the dock that opened it', () => {
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(assistant({ content: <Chat /> })))
      const link = screen.getByRole('button', { name: 'Inspect Living spending' })
      link.focus()
      fireEvent.click(link)
      expect(document.activeElement).toBe(dialogOf('Living spending'))
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(document.activeElement).toBe(link)
    })
  })

  describe('the exit (spec §2.1 motion)', () => {
    it('fades a still copy of the closing dialog: inert, aria-hidden, with nothing in it that answers a lookup', () => {
      withAnimations(() => {
        render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
        act(() => panel().open(request('receipt', 'Net worth', {
          content: <form><label htmlFor="amount">Amount</label><input id="amount" name="amount" defaultValue="12" /></form>,
        })))
        fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '34' } })
        fireEvent.click(closeOf(dialogOf('Net worth')))
        // For assistive tech, focus and lookups the dialog is already gone, and the page is live…
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(document.getElementById('amount')).toBeNull()
        expect(content().hasAttribute('inert')).toBe(false)
        // …while its copy fades out with the last content still in it.
        const ghost = document.querySelector('.dialog.is-leaving') as HTMLElement
        expect(ghost).toBeTruthy()
        const layer = ghost.closest('.dialog-layer') as HTMLElement
        expect(layer.classList.contains('is-leaving')).toBe(true)
        expect(layer.getAttribute('aria-hidden')).toBe('true')
        expect(layer.hasAttribute('inert')).toBe(true)
        expect(ghost.getAttribute('role')).toBeNull()
        expect(ghost.textContent).toContain('Net worth')
        expect(ghost.querySelector('[id], [name], [for]')).toBeNull()
        expect((ghost.querySelector('input') as HTMLInputElement).value).toBe('34')
        fireEvent.animationEnd(ghost)
        expect(document.querySelector('.dialog-layer')).toBeNull()
      })
    })

    it('unmounts the copy on the fallback timer when no animationend arrives', () => {
      vi.useFakeTimers()
      try {
        withAnimations(() => {
          render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
          act(() => panel().open(request('receipt', 'Net worth')))
          act(() => panel().close())
          expect(document.querySelector('.dialog.is-leaving')).toBeTruthy()
          act(() => { vi.advanceTimersByTime(MOTION_MS.fast + 49) })
          expect(document.querySelector('.dialog.is-leaving')).toBeTruthy()
          act(() => { vi.advanceTimersByTime(1) })
          expect(document.querySelector('.dialog-layer')).toBeNull()
        })
      } finally {
        vi.useRealTimers()
      }
    })

    it('a dialog opened during the exit beat replaces the copy', () => {
      withAnimations(() => {
        render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
        act(() => panel().open(request('receipt', 'Net worth')))
        act(() => panel().close())
        act(() => panel().open(request('next', 'Spending')))
        expect(document.querySelectorAll('.dialog-layer')).toHaveLength(1)
        expect(document.querySelector('.dialog.is-leaving')).toBeNull()
        expect(dialogOf('Spending')).toBeTruthy()
      })
    })

    it('fades no exit copy for Back — the dialog below takes its place as the closing one slides out — and keeps none under reduced motion', () => {
      withAnimations(() => {
        render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
        act(() => panel().open(request('first', 'First')))
        act(() => panel().open(request('second', 'Second')))
        act(() => panel().back())
        // Back empties no layer, so nothing fades over the page: the closing dialog's only copy is the stacked
        // slide's (2026-12-09 dialog polish spec §3.2), leaving to the right inside the live layer.
        expect(document.querySelector('.dialog.is-leaving')).toBeNull()
        expect(document.querySelector('.dialog-layer.is-leaving')).toBeNull()
        expect(document.querySelectorAll('.dialog-layer')).toHaveLength(1)
        expect(document.querySelector('.dialog-layer > .dialog-stack-copy[data-leave="pop"]')).not.toBeNull()
      })
      cleanup()
      vi.stubGlobal('matchMedia', () => ({ matches: true }))
      try {
        withAnimations(() => {
          render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
          act(() => panel().open(request('receipt', 'Net worth')))
          act(() => panel().close())
          expect(document.querySelector('.dialog-layer')).toBeNull()
        })
      } finally {
        vi.unstubAllGlobals()
      }
    })
  })
})

// 2026-09-23 spec §C10 (charts F1): a docked panel narrows the page, text above the drilled
// chart rewraps and the chart slid ~350px under the pointer. A dock request can name the element to
// hold in place while the dock opens — and again while it lets go. A dialog never narrows the page,
// so it never holds anything (2026-12-09 dialog surfaces spec §3.1).
describe('holding the drilled element while the dock reflows the page', () => {
  function AnchoredHarness({ surface = 'dock' }: { surface?: 'dialog' | 'dock' }) {
    const panel = useDetailPanel()!
    return <>
      <section data-testid="chart">chart</section>
      <button type="button" onClick={() => panel.open({ id: 'chart', title: 'August', surface, content: <p>detail</p>, anchor: screen.getByTestId('chart') })}>Drill</button>
    </>
  }
  beforeEach(() => vi.mocked(holdPosition).mockClear())

  it('holds the anchor when the dock opens, and again when it closes', () => {
    render(<DetailPanelProvider><AnchoredHarness /></DetailPanelProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Drill' }))
    expect(holdPosition).toHaveBeenCalledTimes(1)
    expect(holdPosition).toHaveBeenLastCalledWith(screen.getByTestId('chart'))
    fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
    expect(holdPosition).toHaveBeenCalledTimes(2)
    expect(holdPosition).toHaveBeenLastCalledWith(screen.getByTestId('chart'))
  })

  it('reads a getter anchor when the dock moves the page, and holds nothing when it answers null', () => {
    let answer: HTMLElement | null = null
    function GetterHarness() {
      const panel = useDetailPanel()!
      return <>
        <section data-testid="chart">chart</section>
        <button type="button" onClick={() => panel.open({ id: 'chart', title: 'August', surface: 'dock', content: <p>detail</p>, anchor: () => answer })}>Drill</button>
      </>
    }
    render(<DetailPanelProvider><GetterHarness /></DetailPanelProvider>)
    // The requester declines at open time (ChartCard on arrival): nothing is held at all.
    fireEvent.click(screen.getByRole('button', { name: 'Drill' }))
    expect(holdPosition).not.toHaveBeenCalled()
    // …but is asked again when the dock lets go, and holds what it names then.
    answer = screen.getByTestId('chart')
    fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
    expect(holdPosition).toHaveBeenCalledTimes(1)
    expect(holdPosition).toHaveBeenLastCalledWith(screen.getByTestId('chart'))
  })

  it('does not hold again for the surface already open, and never for an overlay', () => {
    render(<DetailPanelProvider><AnchoredHarness /></DetailPanelProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Drill' }))
    // A second drill updates the open surface in place: the dock does not move.
    fireEvent.click(screen.getByRole('button', { name: 'Drill' }))
    expect(holdPosition).toHaveBeenCalledTimes(1)
    cleanup()
    vi.mocked(holdPosition).mockClear()
    // Too narrow to dock: an overlay floats over the page, which does not reflow under it.
    setViewport(1000)
    render(<DetailPanelProvider><AnchoredHarness /></DetailPanelProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Drill' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
    expect(holdPosition).not.toHaveBeenCalled()
  })

  it('never holds for a dialog: it does not narrow the page', () => {
    render(<DetailPanelProvider><AnchoredHarness surface="dialog" /></DetailPanelProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Drill' }))
    fireEvent.click(closeOf(dialogOf('August')))
    expect(holdPosition).not.toHaveBeenCalled()
  })
})

// 2026-12-09 dialog polish, lane G (the frame): §1 placement, §2 the page under a dialog, §7 the dock's ×,
// §8.1 the title's colour dot. jsdom lays nothing out, scrolls nothing and observes no resizes: what a
// test needs of those, it stubs.
describe('the frame (2026-12-09 dialog polish §1, §2, §8.1)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    document.documentElement.style.overflow = ''
  })

  it('wraps the body in one .dialog-content, which holds the content — page-owned hosts included (D30)', () => {
    const { host, content: hosted } = persistentContent('<label>Name <input></label>')
    render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
    act(() => panel().open(request('receipt', 'Net worth', { content: <p>Figure</p> })))
    const body = dialogOf('Net worth').querySelector(':scope > .dialog-body') as HTMLElement
    expect(Array.from(body.children).map((child) => child.className)).toEqual(['dialog-content'])
    expect(body.querySelector(':scope > .dialog-content')?.textContent).toBe('Figure')
    act(() => panel().open(request('card', 'New card', { content: hosted })))
    expect(host.closest('.dialog-content')?.parentElement?.classList.contains('dialog-body')).toBe(true)
  })

  it('hands a wheel over the dim to the page: the document scrolls by script, under the kept lock (D31)', () => {
    const scrollBy = vi.fn()
    vi.stubGlobal('scrollBy', scrollBy)
    render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
    act(() => panel().open(request('receipt', 'Net worth')))
    fireEvent.wheel(backdrop(), { deltaY: 30 })
    expect(scrollBy).toHaveBeenCalledWith({ left: 0, top: 30, behavior: 'instant' })
    // The page stays locked and the dialog stays open: only the wheel is handed on.
    expect(document.documentElement.style.overflow).toBe('hidden')
    expect(dialogOf('Net worth')).toBeTruthy()
    // A wheel over the dialog itself is the dialog's own: it never reaches the page.
    fireEvent.wheel(dialogOf('Net worth'), { deltaY: 30 })
    expect(scrollBy).toHaveBeenCalledTimes(1)
  })

  it("opens the title with the request's colour as a dot: decoration only, the dialog's name unchanged (D42)", () => {
    render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
    act(() => panel().open(request('slice', 'Groceries', { accent: '#3987e5' })))
    const dialog = dialogOf('Groceries')
    const title = dialog.querySelector('h2.dialog-title') as HTMLElement
    const dot = title.firstElementChild as HTMLElement
    expect(dot.className).toBe('dialog-title-dot')
    expect(dot.getAttribute('aria-hidden')).toBe('true')
    expect(dot.textContent).toBe('')
    expect(dot.style.getPropertyValue('--dot')).toBe('#3987e5')
    expect(title.textContent).toBe('Groceries')
    // Stepping to another element updates the colour in place; a request without one shows no dot.
    act(() => panel().update('slice', { title: 'Dining', accent: 'rgb(217, 89, 38)' }))
    expect(dialogOf('Dining').querySelector('.dialog-title-dot')?.getAttribute('style')).toContain('--dot: rgb(217, 89, 38)')
    act(() => panel().close())
    act(() => panel().open(request('receipt', 'Net worth')))
    expect(dialogOf('Net worth').querySelector('.dialog-title-dot')).toBeNull()
  })

  it('brings the return target into view as the caret lands on it, and leaves a target in view alone (D32)', () => {
    render(<DetailPanelProvider><Capture /><button type="button">Opener</button></DetailPanelProvider>)
    const opener = screen.getByRole('button', { name: 'Opener' })
    const scrollIntoView = vi.fn()
    opener.scrollIntoView = scrollIntoView
    let box = { top: 300, bottom: 330 }
    opener.getBoundingClientRect = () => ({ ...box, left: 0, right: 80, width: 80, height: 30, x: 0, y: box.top, toJSON: () => ({}) }) as DOMRect
    opener.focus()
    act(() => panel().open(request('receipt', 'Net worth')))
    act(() => panel().close())
    expect(document.activeElement).toBe(opener)
    expect(scrollIntoView).not.toHaveBeenCalled()
    // The page scrolled under the dialog: the opener now sits below the window.
    opener.focus()
    act(() => panel().open(request('receipt', 'Net worth')))
    box = { top: 1400, bottom: 1430 }
    act(() => panel().close())
    expect(document.activeElement).toBe(opener)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' })
  })

  it('never scrolls the page under the scrim for a caret handed back inside a dialog: its body is its scroller (D32)', () => {
    const page = persistentContent('<button type="button">Open receipt</button>')
    render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
    act(() => panel().open(request('form', 'New card', { content: page.content })))
    const opener = page.host.querySelector('button') as HTMLElement
    const scrollIntoView = vi.fn()
    opener.scrollIntoView = scrollIntoView
    // Below the window's edge, as a long form's last control can stand.
    opener.getBoundingClientRect = () => ({ top: 1400, bottom: 1430, left: 0, right: 80, width: 80, height: 30, x: 0, y: 1400, toJSON: () => ({}) }) as DOMRect
    opener.focus()
    act(() => panel().open(request('receipt', 'Receipt')))
    fireEvent.click(within(dialogOf('Receipt')).getByRole('button', { name: 'Back to New card' }))
    expect(document.activeElement).toBe(opener)
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('places the dialog on top by script: centered on open, held past the settle window, afresh when Back returns to the one below (D27, D28)', () => {
    // An 800px window; the first dialog is 300px tall, the second 500px. Each ResizeObserver is recorded
    // and fired by hand (without one the CSS fallback stands, by design): one per dialog on top.
    vi.useFakeTimers()
    type Observed = { fire: () => void; targets: Element[]; disconnected: boolean }
    const observers: Observed[] = []
    vi.stubGlobal('ResizeObserver', class {
      private readonly record: Observed
      constructor(callback: () => void) {
        this.record = { fire: () => callback(), targets: [], disconnected: false }
        observers.push(this.record)
      }
      observe(target: Element) { this.record.targets.push(target) }
      unobserve() {}
      disconnect() { this.record.disconnected = true }
    })
    // The frame's own: the observers that watch a dialog's content (a BusyButton keeps one of its own).
    const frames = () => observers.filter((observer) => observer.targets.some((target) => target.classList.contains('dialog-content')))
    const heights: Record<string, number> = { First: 300, Second: 500 }
    const height = window.innerHeight
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return this.classList.contains('dialog-layer') ? 800 : 0
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const title = this.matches('section.dialog') ? this.querySelector('.dialog-title')?.textContent ?? '' : ''
      const tall = heights[title] ?? 0
      return { top: 0, bottom: tall, left: 0, right: 0, width: 0, height: tall, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    })
    try {
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('first', 'First')))
      const top = (name: string) => dialogOf(name).style.getPropertyValue('--dialog-top')
      expect(top('First')).toBe('250px')
      act(() => panel().open(request('second', 'Second')))
      expect(top('Second')).toBe('150px')
      expect(frames().map((observer) => observer.disconnected)).toEqual([true, false])
      // Past the settle window (it opens at the first frame and lasts MOTION_MS.fast), a size change holds
      // the top: 150 + 560 ≤ 800 − 48. Re-centered, the dialog would stand at 120.
      act(() => vi.advanceTimersByTime(16 + MOTION_MS.fast))
      heights.Second = 560
      act(() => frames()[1].fire())
      expect(top('Second')).toBe('150px')
      // Written by script, never through React: a provider re-render neither resets it nor attaches afresh.
      act(() => panel().update('second', { busy: true }))
      act(() => panel().update('second', { busy: false }))
      expect(top('Second')).toBe('150px')
      expect(frames()).toHaveLength(2)
      fireEvent.click(within(dialogOf('Second')).getByRole('button', { name: 'Back to First' }))
      expect(top('First')).toBe('250px')
      expect(frames().map((observer) => observer.disconnected)).toEqual([true, true, false])
    } finally {
      Object.defineProperty(window, 'innerHeight', { value: height, configurable: true })
      vi.useRealTimers()
    }
  })
})
