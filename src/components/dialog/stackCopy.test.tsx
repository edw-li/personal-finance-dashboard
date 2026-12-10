import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useLayoutEffect, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Dialog from './Dialog'
import { snapshotDialog } from './snapshot'
import { asStackCopy, placeOf } from './stackCopy'
import DetailPanelProvider, { useDetailPanel } from '../details/DetailPanelProvider'
import type { DetailPanelRequest } from '../details/DetailPanelProvider'
import BusyButton from '../feedback/BusyButton'
import { MOTION_MS } from '../../theme/motion'

// Stacked dialogs slide sideways (2026-12-09 dialog polish spec §3.2): a push sends the covered dialog's still copy
// off to the left as the new top comes in from the right; a pop is the mirror. jsdom has no Web Animations, so every
// test that wants a copy stubs `animate`, as the exit's own tests do.

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function withAnimations(run: () => void) {
  Object.defineProperty(HTMLElement.prototype, 'animate', { value: () => ({}), configurable: true, writable: true })
  try {
    run()
  } finally {
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
  }
}

function box(top: number, left: number, width: number, height: number): DOMRect {
  return { top, left, width, height, x: left, y: top, right: left + width, bottom: top + height, toJSON: () => ({}) }
}

/** Lays the dialog out as a browser would: the layer over the window, the dialog centred in it. */
function measureLikeABrowser() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('dialog-layer')) return box(0, 0, 1280, 800)
    if (this.classList.contains('dialog')) return box(96, 304, 672, 420)
    return box(0, 0, 0, 0)
  })
}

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
  ({ id, title, content: <p>{title} in detail</p>, ...rest })

const layers = () => document.querySelectorAll('.dialog-layer')
const stackCopy = () => document.querySelector('.dialog-stack-copy') as HTMLElement | null
const dialogNamed = (name: string) => screen.getByRole('dialog', { name })

function pushSecond() {
  render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
  act(() => panel().open(request('first', 'First')))
  act(() => panel().open(request('second', 'Second')))
}

describe('stackCopy — the copy and its place', () => {
  it("measures the dialog's box from its layer's corner: where the copy is laid, absolutely, in that layer", () => {
    const layer = document.createElement('div')
    const section = document.createElement('section')
    layer.appendChild(section)
    vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue(box(20, 8, 1200, 760))
    vi.spyOn(section, 'getBoundingClientRect').mockReturnValue(box(116, 312, 672, 420))
    expect(placeOf(section)).toEqual({ top: 96, left: 304, width: 672, height: 420 })
  })

  it('makes a still copy a stack copy: neither the exit nor the beat of its own (its box slides), and inert', () => {
    const { container } = render(<section className="dialog" role="dialog"><p>First in detail</p></section>)
    const node = snapshotDialog(container.firstElementChild as HTMLElement).node
    node.classList.add('is-beat')
    asStackCopy(node)
    expect(node.className).toBe('dialog')
    expect(node.hasAttribute('inert')).toBe(true)
  })
})

describe('stacked dialogs slide sideways (provider)', () => {
  it('a push lays the covered dialog\'s copy where it stood, before the new top, which enters from the side', () => {
    withAnimations(() => {
      measureLikeABrowser()
      pushSecond()
      expect(layers()).toHaveLength(1)
      const layer = layers()[0] as HTMLElement
      const wrapper = stackCopy() as HTMLElement
      // After the backdrop and before the live section, so the section paints over it.
      expect(Array.from(layer.children).map((child) => child.className)).toEqual(['dialog-backdrop', 'dialog-stack-copy', 'dialog dialog-m'])
      expect(wrapper.getAttribute('data-leave')).toBe('push')
      expect([wrapper.style.top, wrapper.style.left, wrapper.style.width, wrapper.style.height]).toEqual(['96px', '304px', '672px', '420px'])
      // A still copy: nothing in it is a dialog, takes the caret or answers a lookup.
      expect(wrapper.getAttribute('aria-hidden')).toBe('true')
      expect(wrapper.hasAttribute('inert')).toBe(true)
      const copy = wrapper.firstElementChild as HTMLElement
      expect(copy.className).toBe('dialog dialog-m')
      expect(copy.getAttribute('role')).toBeNull()
      expect(copy.textContent).toContain('First in detail')
      expect(screen.getAllByRole('dialog')).toHaveLength(1)
      expect(dialogNamed('Second').getAttribute('data-enter')).toBe('push')
    })
  })

  it("a reader's Back is the mirror: the closing dialog's copy leaves, the one below comes back from the other side", () => {
    withAnimations(() => {
      pushSecond()
      act(() => panel().back())
      // One slide at a time: the pop's copy replaces the push's.
      expect(document.querySelectorAll('.dialog-stack-copy')).toHaveLength(1)
      const wrapper = stackCopy() as HTMLElement
      expect(wrapper.getAttribute('data-leave')).toBe('pop')
      expect(wrapper.textContent).toContain('Second in detail')
      expect(dialogNamed('First').getAttribute('data-enter')).toBe('pop')
      // Back fades nothing: the dialog below takes the closing one's place.
      expect(document.querySelector('.is-leaving')).toBeNull()
    })
  })

  it('the copy goes at the end of its own slide, never of an animation inside it', () => {
    withAnimations(() => {
      pushSecond()
      const wrapper = stackCopy() as HTMLElement
      fireEvent.animationEnd(wrapper.firstElementChild as HTMLElement)
      expect(stackCopy()).toBe(wrapper)
      fireEvent.animationEnd(wrapper)
      expect(stackCopy()).toBeNull()
    })
  })

  it('or on the fallback timer, glide + 50 — and the new top keeps its entrance: nothing replays it', () => {
    vi.useFakeTimers()
    withAnimations(() => {
      pushSecond()
      act(() => { vi.advanceTimersByTime(MOTION_MS.glide + 49) })
      expect(stackCopy()).not.toBeNull()
      act(() => { vi.advanceTimersByTime(1) })
      expect(stackCopy()).toBeNull()
      // Dropping data-enter would hand the section the default rise, which would then play: it stays while the
      // dialog stays on top, through any update.
      act(() => panel().update('second', { subtitle: '2 events' }))
      expect(dialogNamed('Second').getAttribute('data-enter')).toBe('push')
    })
  })

  it('a dialog that opens on an empty layer keeps the default entrance', () => {
    withAnimations(() => {
      render(<DetailPanelProvider><Capture /></DetailPanelProvider>)
      act(() => panel().open(request('first', 'First')))
      expect(stackCopy()).toBeNull()
      expect(dialogNamed('First').hasAttribute('data-enter')).toBe(false)
    })
  })

  it('a layer that empties mid-slide takes the slide with it: only the exit fades', () => {
    withAnimations(() => {
      pushSecond()
      act(() => panel().close())
      expect(stackCopy()).toBeNull()
      expect(layers()).toHaveLength(1)
      const ghost = document.querySelector('.dialog-layer.is-leaving > .dialog.is-leaving') as HTMLElement
      expect(ghost.textContent).toContain('Second in detail')
      // A dialog that opens next starts on an empty layer: no slide is remembered for it.
      act(() => panel().open(request('second', 'Second')))
      expect(dialogNamed('Second').hasAttribute('data-enter')).toBe(false)
    })
  })

  it('swaps at once under reduced motion, or where nothing animates', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    withAnimations(() => {
      pushSecond()
      expect(stackCopy()).toBeNull()
      expect(dialogNamed('Second').hasAttribute('data-enter')).toBe(false)
      act(() => panel().back())
      expect(stackCopy()).toBeNull()
      expect(dialogNamed('First').hasAttribute('data-enter')).toBe(false)
    })
    cleanup()
    vi.unstubAllGlobals()
    // jsdom as it is: no Web Animations.
    pushSecond()
    expect(stackCopy()).toBeNull()
    expect(dialogNamed('Second').hasAttribute('data-enter')).toBe(false)
  })
})

/** The calendar day's "Your figure": a page's form dialog over a provider-owned one, which its page closes as its
 *  save resolves — onto the day below — clearing its draft in the same commit, as a page does (review I-1). */
let land: () => void = () => {}
function YourFigure({ shown = true }: { shown?: boolean }) {
  const [open, setOpen] = useState(true)
  const [saving, setSaving] = useState(false)
  const [amount, setAmount] = useState('1,250')
  useLayoutEffect(() => {
    land = () => {
      setSaving(false)
      setOpen(false)
      setAmount('')
    }
  })
  if (!shown) return null
  return (
    <Dialog id="calendar:figure" open={open} title="Your figure" busy={saving} onClose={() => setOpen(false)}>
      <form onSubmit={(event) => { event.preventDefault(); setSaving(true) }}>
        <label>Amount <input value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
        <div className="form-inset-foot">
          <BusyButton type="submit" className="button button-primary" busy={saving}>Save figure</BusyButton>
        </div>
      </form>
    </Dialog>
  )
}

describe('a save that closes onto the dialog below (spec §3.2, §6.1)', () => {
  it('slides back with the copy its <Dialog> armed — and plays no beat', () => {
    withAnimations(() => {
      const view = render(<DetailPanelProvider><Capture /><YourFigure shown={false} /></DetailPanelProvider>)
      act(() => panel().open(request('day', 'Saturday 12')))
      view.rerender(<DetailPanelProvider><Capture /><YourFigure /></DetailPanelProvider>)
      expect(dialogNamed('Your figure').getAttribute('data-enter')).toBe('push')
      fireEvent.click(screen.getByRole('button', { name: 'Save figure' }))
      act(() => land())
      expect(dialogNamed('Saturday 12').getAttribute('data-enter')).toBe('pop')
      const wrapper = stackCopy() as HTMLElement
      expect(wrapper.getAttribute('data-leave')).toBe('pop')
      // The copy its <Dialog> armed before the commit that cleared the draft: it still shows what the reader saw.
      expect(wrapper.querySelector('input')?.value).toBe('1,250')
      // No beat: nothing says it saved, and no copy holds over the day.
      expect(wrapper.querySelector('.is-success')).toBeNull()
      expect(layers()).toHaveLength(1)
      expect(document.querySelector('.is-beating, .is-beat')).toBeNull()
    })
  })
})
