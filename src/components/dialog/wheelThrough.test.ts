import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWheelThrough, wheelDelta } from './wheelThrough'
import type { WheelLike } from './wheelThrough'

// 2026-12-09 dialog polish spec §2.1 (D31): a wheel over the dim scrolls the page by script, under the
// kept lock. jsdom scrolls nothing: scrollBy and scrollTo are recorded, and the page's size and position
// are the test's own.

const wheel = (deltaY: number, rest: Partial<WheelLike> = {}): WheelLike => ({ deltaX: 0, deltaY, deltaMode: 0, ctrlKey: false, ...rest })

let scrollBy: ReturnType<typeof vi.fn>
let scrollTo: ReturnType<typeof vi.fn>
let reduce = false
const root = document.documentElement
const innerHeight = window.innerHeight
const innerWidth = window.innerWidth

beforeEach(() => {
  vi.useFakeTimers()
  reduce = false
  scrollBy = vi.fn()
  scrollTo = vi.fn()
  vi.stubGlobal('scrollBy', scrollBy)
  vi.stubGlobal('scrollTo', scrollTo)
  vi.stubGlobal('matchMedia', (query: string) => ({ get matches() { return query.includes('reduce') && reduce } }))
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
  Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true })
  Object.defineProperty(window, 'scrollY', { value: 1000, configurable: true })
  Object.defineProperty(window, 'scrollX', { value: 0, configurable: true })
  // A page 4000px tall in an 800px window: it scrolls from 0 to 3200.
  Object.defineProperty(root, 'scrollHeight', { value: 4000, configurable: true })
  Object.defineProperty(root, 'clientHeight', { value: 800, configurable: true })
  Object.defineProperty(root, 'scrollWidth', { value: 1200, configurable: true })
  Object.defineProperty(root, 'clientWidth', { value: 1200, configurable: true })
})

afterEach(() => {
  for (const name of ['scrollHeight', 'clientHeight', 'scrollWidth', 'clientWidth']) Reflect.deleteProperty(root, name)
  Object.defineProperty(window, 'innerHeight', { value: innerHeight, configurable: true })
  Object.defineProperty(window, 'innerWidth', { value: innerWidth, configurable: true })
  Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('wheelDelta', () => {
  it('reads pixels as they are, lines as 16px and pages as the window: its height down, its width across', () => {
    expect(wheelDelta(wheel(30))).toEqual({ left: 0, top: 30 })
    expect(wheelDelta(wheel(3, { deltaMode: 1 }))).toEqual({ left: 0, top: 48 })
    expect(wheelDelta(wheel(-1, { deltaMode: 2 }))).toEqual({ left: 0, top: -800 })
    expect(wheelDelta(wheel(0, { deltaX: 2, deltaMode: 1 }))).toEqual({ left: 32, top: 0 })
    expect(wheelDelta(wheel(1, { deltaX: -1, deltaMode: 2 }))).toEqual({ left: -1280, top: 800 })
  })
})

describe('wheelThrough', () => {
  it("scrolls a touchpad's small deltas at once", () => {
    const through = createWheelThrough()
    through(wheel(12))
    through(wheel(-30))
    expect(scrollBy.mock.calls).toEqual([
      [{ left: 0, top: 12, behavior: 'instant' }],
      [{ left: 0, top: -30, behavior: 'instant' }],
    ])
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('leaves a ctrl wheel alone: that is a pinch or the browser zoom', () => {
    const through = createWheelThrough()
    through(wheel(120, { ctrlKey: true }))
    expect(scrollBy).not.toHaveBeenCalled()
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('does nothing for a wheel that moves neither axis', () => {
    createWheelThrough()(wheel(0))
    expect(scrollBy).not.toHaveBeenCalled()
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('scrolls a notch smoothly toward a target that adds up notch by notch', () => {
    const through = createWheelThrough()
    through(wheel(100))
    // The smooth scroll is still on its way: the page has not moved, and the next notch adds to the target.
    through(wheel(100))
    // Four lines: 64px, a notch too.
    through(wheel(4, { deltaMode: 1 }))
    expect(scrollTo.mock.calls).toEqual([
      [{ left: 0, top: 1100, behavior: 'smooth' }],
      [{ left: 0, top: 1200, behavior: 'smooth' }],
      [{ left: 0, top: 1264, behavior: 'smooth' }],
    ])
    expect(scrollBy).not.toHaveBeenCalled()
  })

  it('keeps the target within the page, so wheeling back never has to unwind an overshoot', () => {
    const through = createWheelThrough()
    through(wheel(1500))
    through(wheel(1500))
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, top: 3200, behavior: 'smooth' })
    through(wheel(-100))
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, top: 3100, behavior: 'smooth' })
  })

  it('starts again from where the page is once the scroll ends (scrollend)', () => {
    const through = createWheelThrough()
    through(wheel(100))
    Object.defineProperty(window, 'scrollY', { value: 1100, configurable: true })
    document.dispatchEvent(new Event('scrollend'))
    Object.defineProperty(window, 'scrollY', { value: 1500, configurable: true })
    through(wheel(100))
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, top: 1600, behavior: 'smooth' })
  })

  it('…or after 300ms without a wheel, where no scrollend comes', () => {
    const through = createWheelThrough()
    through(wheel(100))
    vi.advanceTimersByTime(299)
    through(wheel(100))
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, top: 1200, behavior: 'smooth' })
    vi.advanceTimersByTime(300)
    Object.defineProperty(window, 'scrollY', { value: 1500, configurable: true })
    through(wheel(100))
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, top: 1600, behavior: 'smooth' })
  })

  it('folds small deltas into a smooth scroll under way: an instant one would abort it and stop short', () => {
    const through = createWheelThrough()
    through(wheel(100))
    // A wheel spinning free, or a touchpad, mixes sizes: each small delta joins the target, from the
    // target — never from wherever the smooth scroll had got to (the page still reads 1000 here).
    through(wheel(20))
    through(wheel(-12))
    expect(scrollTo.mock.calls).toEqual([
      [{ left: 0, top: 1100, behavior: 'smooth' }],
      [{ left: 0, top: 1120, behavior: 'smooth' }],
      [{ left: 0, top: 1108, behavior: 'smooth' }],
    ])
    expect(scrollBy).not.toHaveBeenCalled()
    // Once the scroll ends, a small delta scrolls at once again, from where the page is.
    document.dispatchEvent(new Event('scrollend'))
    through(wheel(20))
    expect(scrollBy).toHaveBeenCalledWith({ left: 0, top: 20, behavior: 'instant' })
    expect(scrollTo).toHaveBeenCalledTimes(3)
  })

  it('a small delta keeps the target alive: the 300ms without a wheel counts from the last one', () => {
    const through = createWheelThrough()
    through(wheel(100))
    vi.advanceTimersByTime(250)
    through(wheel(10))
    vi.advanceTimersByTime(250)
    through(wheel(100))
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, top: 1210, behavior: 'smooth' })
  })

  it('scrolls every wheel at once under reduced motion', () => {
    reduce = true
    createWheelThrough()(wheel(240))
    expect(scrollBy).toHaveBeenCalledWith({ left: 0, top: 240, behavior: 'instant' })
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('drops a smooth target left from before once motion is reduced: the next scroll counts from the page', () => {
    const through = createWheelThrough()
    through(wheel(100))
    reduce = true
    through(wheel(100))
    expect(scrollBy).toHaveBeenCalledWith({ left: 0, top: 100, behavior: 'instant' })
    reduce = false
    Object.defineProperty(window, 'scrollY', { value: 1300, configurable: true })
    through(wheel(100))
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, top: 1400, behavior: 'smooth' })
  })

  it('scrolls the page sideways where it can', () => {
    const through = createWheelThrough()
    through(wheel(0, { deltaX: 20 }))
    expect(scrollBy).toHaveBeenCalledWith({ left: 20, top: 0, behavior: 'instant' })
    // A page no wider than the window has nowhere to go sideways.
    through(wheel(0, { deltaX: 200 }))
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, top: 1000, behavior: 'smooth' })
    Object.defineProperty(root, 'scrollWidth', { value: 1600, configurable: true })
    vi.advanceTimersByTime(300)
    through(wheel(0, { deltaX: 200 }))
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 200, top: 1000, behavior: 'smooth' })
  })
})
