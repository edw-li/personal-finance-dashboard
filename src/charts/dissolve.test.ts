import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EASE_OUT, MOTION_MS } from '../theme/motion'
import { dissolve, dissolving, endDissolve, holdPicture } from './dissolve'
import type { Dissolvable } from './dissolve'

// jsdom has neither CSS.supports, Web Animations nor a 2d context; each is stood in for with the
// little this module asks of it.
interface FakeFade { keyframes: Keyframe[]; options: KeyframeAnimationOptions; cancel: ReturnType<typeof vi.fn>; finish: () => void }
let fades: FakeFade[] = []
let supports = true

function mount(width = 640, height = 320) {
  const host = document.createElement('div')
  const live = document.createElement('div') // the engine's root: the canvases
  const tooltip = document.createElement('div') // its tooltip, a sibling of the root
  host.append(live, tooltip)
  document.body.append(host)
  const picture = () => Object.assign(document.createElement('canvas'), { width, height })
  const chart: Dissolvable & { renderToCanvas: ReturnType<typeof vi.fn> } = {
    getDom: () => host,
    renderToCanvas: vi.fn(picture),
  }
  return { host, live, tooltip, chart }
}

beforeEach(() => {
  fades = []
  supports = true
  vi.stubGlobal('CSS', { supports: (property: string, value: string) => supports && property === 'mix-blend-mode' && value === 'plus-lighter' })
  Element.prototype.animate = function animate(this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
    let finish = () => {}
    const finished = new Promise<void>((resolve) => { finish = resolve })
    const fade: FakeFade = { keyframes, options, cancel: vi.fn(), finish }
    fades.push(fade)
    return { finished, cancel: fade.cancel } as unknown as Animation
  } as unknown as typeof Element.prototype.animate
})
afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  delete (Element.prototype as { animate?: unknown }).animate
})

describe('holdPicture', () => {
  it('copies the picture on screen, on no background, so the card shows through it', () => {
    const { chart } = mount()
    const held = holdPicture(chart)
    expect(held).toBe(chart.renderToCanvas.mock.results[0].value)
    expect(chart.renderToCanvas).toHaveBeenCalledWith({ backgroundColor: 'transparent' })
  })

  it('holds nothing where the sum cannot be drawn, so the caller cuts as it always did', () => {
    const { chart } = mount()
    supports = false
    expect(holdPicture(chart)).toBeNull()
    expect(chart.renderToCanvas).not.toHaveBeenCalled()
  })

  it('holds nothing of a chart that has no size or cannot be copied', () => {
    expect(holdPicture(mount(0, 0).chart)).toBeNull()
    const { chart } = mount()
    chart.renderToCanvas.mockImplementation(() => { throw new Error('no canvas renderer') })
    expect(holdPicture(chart)).toBeNull()
  })
})

describe('dissolve', () => {
  it('lays the old picture over the live one, out of the way of the pointer and of readers', () => {
    const { host, live, tooltip, chart } = mount()
    const leaving = holdPicture(chart)!
    dissolve(chart, leaving)
    // Directly above the engine's canvases and below its tooltip.
    expect([...host.children]).toEqual([live, leaving, tooltip])
    expect(leaving.getAttribute('aria-hidden')).toBe('true')
    expect(leaving.style.pointerEvents).toBe('none')
    expect(leaving.style.position).toBe('absolute')
    expect(dissolving(host)).toBe(true)
  })

  it('adds the two pictures at weights that sum to one, on one clock and one curve', () => {
    const { host, chart } = mount()
    const leaving = holdPicture(chart)!
    dissolve(chart, leaving)
    // plus-lighter inside an isolated group: what both pictures share keeps its exact colour.
    expect(leaving.style.mixBlendMode).toBe('plus-lighter')
    expect(host.style.isolation).toBe('isolate')
    expect(fades).toHaveLength(2)
    const [out, into] = fades
    expect(out.keyframes).toEqual([{ opacity: 1 }, { opacity: 0 }])
    expect(into.keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }])
    expect(out.options).toEqual({ duration: MOTION_MS.page, easing: EASE_OUT, fill: 'both' })
    expect(into.options).toEqual(out.options)
  })

  it('positions the host for the copy only when nothing else has', () => {
    const { host, chart } = mount()
    dissolve(chart, holdPicture(chart)!)
    expect(host.style.position).toBe('relative')
    const fixed = mount()
    fixed.host.style.position = 'absolute'
    dissolve(fixed.chart, holdPicture(fixed.chart)!)
    expect(fixed.host.style.position).toBe('absolute')
  })

  it('leaves nothing behind when it ends', async () => {
    const { host, live, tooltip, chart } = mount()
    dissolve(chart, holdPicture(chart)!)
    fades[0].finish()
    await Promise.resolve()
    await Promise.resolve()
    expect([...host.children]).toEqual([live, tooltip])
    expect(host.style.isolation).toBe('')
    expect(dissolving(host)).toBe(false)
    // Both fades are released, so the live canvases are back on their own opacity.
    expect(fades.every((fade) => fade.cancel.mock.calls.length === 1)).toBe(true)
  })

  it('can be dropped where it stands (the chart is disposed)', () => {
    const { host, live, tooltip, chart } = mount()
    dissolve(chart, holdPicture(chart)!)
    endDissolve(host)
    expect([...host.children]).toEqual([live, tooltip])
    expect(host.style.isolation).toBe('')
    endDissolve(host) // twice is nothing
    expect(fades.every((fade) => fade.cancel.mock.calls.length === 1)).toBe(true)
  })

  it('does nothing for a host the engine has not drawn into', () => {
    const { host, chart } = mount()
    host.replaceChildren()
    dissolve(chart, Object.assign(document.createElement('canvas'), { width: 2, height: 2 }))
    expect(fades).toHaveLength(0)
    expect(host.children).toHaveLength(0)
  })
})

describe('a second change mid-dissolve', () => {
  it('leaves from what is on screen: both pictures, added at the weights of that instant', () => {
    const { chart } = mount(640, 320)
    const first = holdPicture(chart)!
    dissolve(chart, first)
    // 30% of the old picture is still showing.
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => ({ opacity: el === first ? '0.3' : '1', position: 'relative' }) as CSSStyleDeclaration)
    const drawn: { alpha: number; image: unknown; mode: string }[] = []
    const ctx = {
      canvas: document.createElement('canvas'),
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      drawImage(image: unknown) { drawn.push({ alpha: this.globalAlpha, image, mode: this.globalCompositeOperation }) },
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
    const held = holdPicture(chart)!
    const live = chart.renderToCanvas.mock.results[1].value
    expect(held).toBe(ctx.canvas)
    expect([held.width, held.height]).toEqual([640, 320])
    expect(drawn).toEqual([
      { alpha: 0.7, image: live, mode: 'lighter' },
      { alpha: 0.3, image: first, mode: 'lighter' },
    ])
  })

  it('replaces the dissolve that was running: one copy, never two', () => {
    const { host, live, tooltip, chart } = mount()
    const first = holdPicture(chart)!
    dissolve(chart, first)
    const second = Object.assign(document.createElement('canvas'), { width: 640, height: 320 })
    dissolve(chart, second)
    expect([...host.children]).toEqual([live, second, tooltip])
    expect(fades.slice(0, 2).every((fade) => fade.cancel.mock.calls.length === 1)).toBe(true)
    // The first one finishing late must not take the second one down with it.
    fades[0].finish()
    return Promise.resolve().then(() => {
      expect([...host.children]).toEqual([live, second, tooltip])
      expect(dissolving(host)).toBe(true)
    })
  })
})
