import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createElement, useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { popoverOpen, usePopoverDismiss } from './usePopoverDismiss'

const onClose = vi.fn()
afterEach(() => { cleanup(); onClose.mockClear() })

// The shape every caller has: a trigger that toggles, a surface with controls, and page content
// beside them. jsdom has no PointerEvent, so fireEvent.pointerDown falls back to a plain Event
// named `pointerdown` — which is exactly what the document listener hears in a browser too.
function Harness({ initiallyOpen = true }: { initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  usePopoverDismiss(open, () => { onClose(); setOpen(false) }, triggerRef, surfaceRef)
  return createElement(
    'div',
    null,
    // react-hooks/refs reads `createElement(type, props)` as "a ref handed to a function"; the
    // JSX form the rule allows is not available in a .ts harness, and nothing reads the refs
    // during render — React attaches them after the commit, as always.
    // eslint-disable-next-line react-hooks/refs
    createElement('button', { ref: triggerRef, type: 'button', 'aria-expanded': open, onClick: () => setOpen((v) => !v) }, 'Customize'),
    // eslint-disable-next-line react-hooks/refs
    open ? createElement('div', { ref: surfaceRef, role: 'dialog', 'aria-label': 'Customize overview' }, createElement('button', { type: 'button' }, 'Done')) : null,
    createElement('p', null, 'elsewhere'),
  )
}

describe('usePopoverDismiss', () => {
  it('closes on a pointerdown outside the surface and its trigger', () => {
    render(createElement(Harness))
    fireEvent.pointerDown(screen.getByText('elsewhere'))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('ignores pointerdowns inside the surface and on the trigger', () => {
    render(createElement(Harness))
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Done' }))
    // The trigger runs its own toggle on click; a close here would make that click re-open.
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Customize' }))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('closes on Escape, refocuses the trigger and marks the event handled', () => {
    render(createElement(Harness))
    const trigger = screen.getByRole('button', { name: 'Customize' })
    // fireEvent returns false when a listener called preventDefault — the signal
    // DetailPanelProvider's own Escape handler yields to.
    expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(false)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(trigger)
  })

  it('leaves an Escape a nearer handler already claimed alone', () => {
    render(createElement(Harness))
    window.addEventListener('keydown', (event) => event.preventDefault(), { capture: true, once: true })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('listens only while open', () => {
    render(createElement(Harness, { initiallyOpen: false }))
    fireEvent.pointerDown(screen.getByText('elsewhere'))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
  })
})

// The dialog layer reads it as a press begins (2026-12-09 dialog polish spec §4.1): a press that closes a popover
// in the dialog is never also a press on the dim. A popover counts while its trigger is in the dialog layer.
describe('popoverOpen', () => {
  const layers: HTMLElement[] = []
  afterEach(() => { layers.splice(0).forEach((layer) => layer.remove()) })
  /** Rendered in a dialog layer, as a dialog's own content renders its popover's trigger. */
  const inLayer = (ui: ReturnType<typeof createElement>) => {
    const layer = document.body.appendChild(document.createElement('div'))
    layer.className = 'dialog-layer'
    layers.push(layer)
    return render(ui, { container: layer })
  }

  it('is up while a popover in a dialog is open: it opens and closes, two are open at once, one unmounts open', () => {
    const toggle = (view: ReturnType<typeof render>) => fireEvent.click(within(view.container).getByRole('button', { name: 'Customize' }))
    expect(popoverOpen()).toBe(false)
    const first = inLayer(createElement(Harness, { initiallyOpen: false }))
    expect(popoverOpen()).toBe(false)
    toggle(first)
    expect(popoverOpen()).toBe(true)
    // A render that subscribes it afresh (a new onClose each time) still counts it once.
    first.rerender(createElement(Harness, { initiallyOpen: false }))
    toggle(first)
    expect(popoverOpen()).toBe(false)
    // Two at once: closing one leaves the other open.
    toggle(first)
    const second = inLayer(createElement(Harness))
    toggle(first)
    expect(popoverOpen()).toBe(true)
    // Unmounted while open, it is open no more.
    second.unmount()
    expect(popoverOpen()).toBe(false)
  })

  it('leaves out a popover the page left open under the dim: its trigger is not in the dialog layer', () => {
    const page = render(createElement(Harness))
    expect(within(page.container).getByRole('dialog', { name: 'Customize overview' })).toBeTruthy()
    expect(popoverOpen()).toBe(false)
    // The same popover in a dialog counts.
    inLayer(createElement(Harness))
    expect(popoverOpen()).toBe(true)
  })
})
