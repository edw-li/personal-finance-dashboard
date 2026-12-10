import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MOTION_MS } from '../../theme/motion'
import { attachDialogGeometry, centeredTop, GLIDE_IGNORE, gutterPx, heldTop, SHEET_QUERY } from './geometry'

// 2026-12-09 dialog polish spec §1 (D27–D30). jsdom lays nothing out, observes no resizes and runs no
// animations: every measure below is the test's own (a stubbed box), the ResizeObserver is a stub the
// test fires, and `animate` records what it was asked for.

describe('the placement math', () => {
  it('keeps max(1rem, 6vh) above and below: the root font size on a short window, 6% of a tall one', () => {
    expect(gutterPx(800, 16)).toBe(48)
    expect(gutterPx(200, 16)).toBe(16)
    expect(gutterPx(1000, 14.4)).toBe(60)
  })

  it('centers a dialog in the layer, never closer to the top than the gutter', () => {
    expect(centeredTop(800, 300, 48)).toBe(250)
    expect(centeredTop(800, 760, 48)).toBe(48)
  })

  it('holds the top while the bottom stays a gutter clear of the layer, then slides up just enough (D27)', () => {
    // 250 + 400 = 650 ≤ 800 − 48: the dialog grows downward and its top stays.
    expect(heldTop(250, 800, 400, 48)).toBe(250)
    // A shrink never moves it.
    expect(heldTop(250, 800, 120, 48)).toBe(250)
    // 250 + 600 = 850 > 752: up by 98px, so its bottom rests on the gutter.
    expect(heldTop(250, 800, 600, 48)).toBe(152)
    // Taller than the layer allows (dialog.css caps it at H − 2·gutter): at the gutter, never above it.
    expect(heldTop(250, 800, 704, 48)).toBe(48)
    expect(heldTop(250, 800, 900, 48)).toBe(48)
  })
})

interface Stage {
  layerH: number
  /** The section's natural height: what it measures with no glide running. */
  height: number
  /** What a running glide shows on screen, read before the glide is let go. */
  glidingRect: { top: number; height: number } | null
  sheet: boolean
  reduce: boolean
  scrollTop: number
  clientHeight: number
  scrollHeight: number
}

let stage: Stage
let observers: Array<{ callback: (entries?: ResizeObserverEntry[]) => void; targets: Element[]; disconnected: boolean }>
let parts: { layer: HTMLElement; section: HTMLElement; header: HTMLElement; body: HTMLElement; content: HTMLElement }
interface Recorded {
  keyframes: Keyframe[]
  options: KeyframeAnimationOptions
  state: 'running' | 'cancelled' | 'finished'
  cancel: ReturnType<typeof vi.fn>
  onfinish: (() => void) | null
}
let animations: Recorded[]
let detach: (() => void) | null = null
const innerHeight = window.innerHeight

function rect(top: number, height: number): DOMRect {
  return { top, bottom: top + height, left: 0, right: 600, width: 600, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect
}

/** A dialog laid out in an 800px layer: layer > section > (header, body > content). */
function build() {
  const layer = document.createElement('div')
  layer.className = 'dialog-layer'
  const section = document.createElement('section')
  section.className = 'dialog'
  const header = document.createElement('header')
  header.className = 'dialog-header'
  const body = document.createElement('div')
  body.className = 'dialog-body'
  const content = document.createElement('div')
  content.className = 'dialog-content'
  body.append(content)
  section.append(header, body)
  layer.append(section)
  document.body.append(layer)
  Object.defineProperty(layer, 'clientHeight', { get: () => stage.layerH, configurable: true })
  layer.getBoundingClientRect = () => rect(0, stage.layerH)
  section.getBoundingClientRect = () => {
    if (stage.glidingRect !== null && live().length > 0) return rect(stage.glidingRect.top, stage.glidingRect.height)
    return rect(Number.parseFloat(section.style.getPropertyValue('--dialog-top')) || 0, stage.height)
  }
  Object.defineProperty(body, 'scrollTop', { get: () => stage.scrollTop, configurable: true })
  Object.defineProperty(body, 'clientHeight', { get: () => stage.clientHeight, configurable: true })
  Object.defineProperty(body, 'scrollHeight', { get: () => stage.scrollHeight, configurable: true })
  parts = { layer, section, header, body, content }
}

/** Web Animations, recorded: each call returns a handle the test can finish or see cancelled. */
function withAnimate() {
  parts.section.animate = ((keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
    const animation: Recorded = { keyframes, options, state: 'running', cancel: vi.fn(), onfinish: null }
    animation.cancel.mockImplementation(() => { animation.state = 'cancelled' })
    animations.push(animation)
    return animation as unknown as Animation
  }) as HTMLElement['animate']
}

/** The animation ran to its end, as a browser reports it. */
function finish(animation: Recorded) {
  animation.state = 'finished'
  animation.onfinish?.()
}

const attach = () => {
  detach = attachDialogGeometry(parts)
}
const top = () => parts.section.style.getPropertyValue('--dialog-top')
/** The content (or `target`) changed size: what the browser's ResizeObserver would deliver. */
function resized(target: Element = parts.content) {
  for (const observer of observers) {
    if (!observer.disconnected && observer.targets.includes(target)) observer.callback([{ target } as ResizeObserverEntry])
  }
}
/** Fake timers run animation frames on a 16ms beat. */
const FRAME_MS = 16
/** Past the settle window: it opens at the dialog's first frame and lasts MOTION_MS.fast (D28). */
const settle = () => vi.advanceTimersByTime(FRAME_MS + MOTION_MS.fast)
const live = () => animations.filter((animation) => animation.state === 'running')
/** Animation frames held back: the test says when the first one comes. */
function holdFrames(): { run: () => void; cancelled: number[] } {
  const frames = new Map<number, FrameRequestCallback>()
  const cancelled: number[] = []
  let next = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    next += 1
    frames.set(next, callback)
    return next
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    cancelled.push(id)
    frames.delete(id)
  })
  return {
    run: () => {
      const due = [...frames.values()]
      frames.clear()
      for (const frame of due) frame(0)
    },
    cancelled,
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  stage = { layerH: 800, height: 300, glidingRect: null, sheet: false, reduce: false, scrollTop: 0, clientHeight: 240, scrollHeight: 240 }
  observers = []
  animations = []
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
  document.documentElement.style.fontSize = '16px'
  vi.stubGlobal('ResizeObserver', class {
    private readonly record: (typeof observers)[number]
    constructor(callback: (entries?: ResizeObserverEntry[]) => void) {
      this.record = { callback, targets: [], disconnected: false }
      observers.push(this.record)
    }
    observe(target: Element) { this.record.targets.push(target) }
    unobserve() {}
    disconnect() { this.record.disconnected = true }
  })
  // A MediaQueryList's `matches` is live: it answers for the window as it is when read.
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return query === SHEET_QUERY ? stage.sheet : query.includes('prefers-reduced-motion: reduce') ? stage.reduce : false
    },
    addEventListener() {},
    removeEventListener() {},
  }))
  build()
})

afterEach(() => {
  detach?.()
  detach = null
  parts.layer.remove()
  document.documentElement.style.fontSize = ''
  Object.defineProperty(window, 'innerHeight', { value: innerHeight, configurable: true })
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('attachDialogGeometry — where the dialog sits (D27, D28)', () => {
  it('centers the dialog in the layer at once, as --dialog-top', () => {
    withAnimate()
    attach()
    // (800 − 300) / 2, above the 48px gutter.
    expect(top()).toBe('250px')
    expect(animations).toHaveLength(0)
  })

  it('watches the content, the header and the layer', () => {
    attach()
    expect(observers).toHaveLength(1)
    expect(observers[0].targets).toEqual([parts.content, parts.header, parts.layer])
  })

  it('re-centers on every size change within the settle window, without a glide (D28)', () => {
    withAnimate()
    attach()
    // A <Dialog> renders its children a commit late: they land with the entrance.
    stage.height = 500
    resized()
    expect(top()).toBe('150px')
    expect(animations).toHaveLength(0)
  })

  it('opens the window at the first frame, never at the attach: a long render before it spends none of it (D28)', () => {
    const frames = holdFrames()
    withAnimate()
    attach()
    // Half a second of synchronous rendering — a <Dialog>'s children mounting — and no frame yet.
    vi.advanceTimersByTime(500)
    stage.height = 500
    // The first frame's delivery: the window opens with it, so the content that landed re-centers.
    resized()
    expect(top()).toBe('150px')
    expect(animations).toHaveLength(0)
    // The frame callback that comes after it changes nothing: the window is already counting.
    frames.run()
    vi.advanceTimersByTime(MOTION_MS.fast)
    stage.height = 600
    resized()
    // 150 + 600 ≤ 800 − 48: held where it stands (re-centered it would be at 100), and glided.
    expect(top()).toBe('150px')
    expect(animations).toHaveLength(1)
  })

  it('…or at the first animation frame, when that comes before any delivery', () => {
    const frames = holdFrames()
    withAnimate()
    attach()
    vi.advanceTimersByTime(100)
    frames.run()
    vi.advanceTimersByTime(MOTION_MS.fast - 1)
    stage.height = 400
    resized()
    // Still within the window: re-centered, no glide.
    expect(top()).toBe('200px')
    expect(animations).toHaveLength(0)
    vi.advanceTimersByTime(1)
    stage.height = 500
    resized()
    // Past it: 200 + 500 ≤ 752, held and glided.
    expect(top()).toBe('200px')
    expect(animations).toHaveLength(1)
  })

  it('without animation frames, opens the window at the attach: the timer alone', () => {
    vi.stubGlobal('requestAnimationFrame', undefined)
    withAnimate()
    attach()
    vi.advanceTimersByTime(MOTION_MS.fast)
    stage.height = 400
    resized()
    expect(top()).toBe('250px')
    expect(animations).toHaveLength(1)
  })

  it('cancels a first frame still pending on cleanup', () => {
    const frames = holdFrames()
    attach()
    detach?.()
    detach = null
    expect(frames.cancelled).toEqual([1])
  })

  it('after the window, holds the top and glides the height: growth goes downward', () => {
    withAnimate()
    attach()
    settle()
    stage.height = 400
    resized()
    expect(top()).toBe('250px')
    expect(animations).toHaveLength(1)
    expect(animations[0].keyframes).toEqual([{ height: '300px' }, { height: '400px' }])
    expect(animations[0].options).toEqual({ duration: MOTION_MS.glide, easing: 'cubic-bezier(0.2, 0, 0, 1)' })
  })

  it('slides up only by as much as keeps the bottom a gutter clear — the top move glides by a FLIP', () => {
    withAnimate()
    attach()
    settle()
    stage.height = 600
    resized()
    // 250 + 600 > 800 − 48: the top goes to 152 at once, and the transform carries it there from 250.
    expect(top()).toBe('152px')
    expect(animations.map((animation) => animation.keyframes)).toEqual([
      [{ height: '300px' }, { height: '600px' }],
      [{ transform: 'translateY(98px)' }, { transform: 'none' }],
    ])
    // The FLIP rides the height's beat and ease, and keeps no fill: no transform outlives it (spec §0).
    for (const animation of animations) {
      expect(animation.options).toEqual({ duration: MOTION_MS.glide, easing: 'cubic-bezier(0.2, 0, 0, 1)' })
      expect(animation.options).not.toHaveProperty('fill')
    }
  })

  it('keeps its top when it shrinks', () => {
    withAnimate()
    attach()
    settle()
    stage.height = 200
    resized()
    expect(top()).toBe('250px')
    expect(animations.map((animation) => animation.keyframes)).toEqual([[{ height: '300px' }, { height: '200px' }]])
  })

  it('a change the header makes counts as one of the dialog\'s own', () => {
    withAnimate()
    attach()
    settle()
    stage.height = 320
    resized(parts.header)
    expect(animations.map((animation) => animation.keyframes)).toEqual([[{ height: '300px' }, { height: '320px' }]])
  })

  it('re-centers on a window resize, without a glide', () => {
    withAnimate()
    attach()
    settle()
    stage.layerH = 600
    Object.defineProperty(window, 'innerHeight', { value: 600, configurable: true })
    window.dispatchEvent(new Event('resize'))
    // (600 − 300) / 2; the gutter is now 36.
    expect(top()).toBe('150px')
    expect(animations).toHaveLength(0)
  })

  it("re-centers when the layer's box changes — a band the guide companion keeps (D29)", () => {
    withAnimate()
    attach()
    settle()
    parts.layer.style.paddingBottom = '200px'
    resized(parts.layer)
    // The content box is 800 − 200 tall: (600 − 300) / 2.
    expect(top()).toBe('150px')
    expect(animations).toHaveLength(0)
  })

  it('places nothing on the phone sheet, and lets go of a top placed before the window narrowed', () => {
    withAnimate()
    attach()
    expect(top()).toBe('250px')
    stage.sheet = true
    window.dispatchEvent(new Event('resize'))
    expect(top()).toBe('')
    settle()
    stage.height = 500
    resized()
    expect(top()).toBe('')
    expect(animations).toHaveLength(0)
  })

  it('under reduced motion, still holds and slides up — at once, never gliding', () => {
    stage.reduce = true
    withAnimate()
    attach()
    settle()
    stage.height = 600
    resized()
    expect(top()).toBe('152px')
    expect(animations).toHaveLength(0)
  })

  it('without element.animate (jsdom), places and holds without gliding', () => {
    attach()
    settle()
    stage.height = 600
    resized()
    expect(top()).toBe('152px')
  })

  it('with nothing laid out (jsdom) or no ResizeObserver, leaves the CSS fallback: no --dialog-top', () => {
    stage.layerH = 0
    attach()
    expect(top()).toBe('')
    detach?.()
    stage.layerH = 800
    vi.stubGlobal('ResizeObserver', undefined)
    attach()
    // Placed once, a dialog could never correct for content that lands after it: the top anchor stands.
    expect(top()).toBe('')
  })
})

describe('attachDialogGeometry — the glide (D30)', () => {
  it('a change during a glide restarts it from what is on screen: the running animations are cancelled, never queued', () => {
    withAnimate()
    attach()
    settle()
    stage.height = 400
    resized()
    const first = animations[0]
    // Mid-glide the dialog stands 350px tall at its top.
    stage.glidingRect = { top: 250, height: 350 }
    stage.height = 700
    resized()
    expect(first.cancel).toHaveBeenCalledTimes(1)
    // 250 + 700 > 752: the top goes to 52, and both glides start where the dialog was drawn.
    expect(top()).toBe('52px')
    expect(live().map((animation) => animation.keyframes)).toEqual([
      [{ height: '350px' }, { height: '700px' }],
      [{ transform: 'translateY(198px)' }, { transform: 'none' }],
    ])
  })

  it('marks a growth into a body that does not scroll is-gliding, so no scrollbar flashes, until it ends', () => {
    withAnimate()
    attach()
    settle()
    stage.height = 400
    resized()
    expect(parts.section.classList.contains('is-gliding')).toBe(true)
    finish(animations[0])
    expect(parts.section.classList.contains('is-gliding')).toBe(false)
  })

  it('keeps the scrollbar of a glide that ends in a scrolling body: no is-gliding', () => {
    withAnimate()
    attach()
    settle()
    stage.height = 704
    stage.scrollHeight = 900
    stage.clientHeight = 640
    resized()
    expect(animations).toHaveLength(2)
    expect(parts.section.classList.contains('is-gliding')).toBe(false)
  })

  it('never marks a shrink, which cannot overflow', () => {
    withAnimate()
    attach()
    settle()
    stage.height = 200
    resized()
    expect(parts.section.classList.contains('is-gliding')).toBe(false)
  })

  it('a resize during a glide lets it go and re-centers', () => {
    withAnimate()
    attach()
    settle()
    stage.height = 400
    resized()
    stage.glidingRect = { top: 250, height: 350 }
    window.dispatchEvent(new Event('resize'))
    expect(animations[0].cancel).toHaveBeenCalledTimes(1)
    expect(parts.section.classList.contains('is-gliding')).toBe(false)
    expect(top()).toBe('200px')
    expect(live()).toHaveLength(0)
  })

  it('lets go of everything on cleanup: the observer, the listeners and a running glide', () => {
    withAnimate()
    attach()
    settle()
    stage.height = 400
    resized()
    detach?.()
    detach = null
    expect(observers[0].disconnected).toBe(true)
    expect(animations[0].cancel).toHaveBeenCalledTimes(1)
    expect(parts.section.classList.contains('is-gliding')).toBe(false)
    stage.layerH = 600
    window.dispatchEvent(new Event('resize'))
    expect(top()).toBe('250px')
  })
})

describe('attachDialogGeometry — scroll shadows (§1.5)', () => {
  const edges = () => parts.body.getAttribute('data-scroll-more')

  it('names the edges the body still hides, on scroll, and removes the attribute when it hides none', () => {
    stage.scrollHeight = 1000
    stage.clientHeight = 400
    attach()
    expect(edges()).toBe('bottom')
    stage.scrollTop = 100
    parts.body.dispatchEvent(new Event('scroll'))
    expect(edges()).toBe('top bottom')
    stage.scrollTop = 600
    parts.body.dispatchEvent(new Event('scroll'))
    expect(edges()).toBe('top')
    // A fully scrolled body a hair short of its scrollHeight is not "more below".
    stage.scrollTop = 599.5
    parts.body.dispatchEvent(new Event('scroll'))
    expect(edges()).toBe('top')
  })

  it('re-reads them when the content changes and on a window resize', () => {
    attach()
    expect(edges()).toBeNull()
    stage.scrollHeight = 1000
    stage.clientHeight = 400
    resized()
    expect(edges()).toBe('bottom')
    stage.scrollHeight = 400
    window.dispatchEvent(new Event('resize'))
    expect(edges()).toBeNull()
  })

  it('writes them on the sheet too, where nothing is placed', () => {
    stage.sheet = true
    stage.scrollHeight = 1000
    stage.clientHeight = 400
    attach()
    expect(edges()).toBe('bottom')
  })

  it('reads them again once a glide ends', () => {
    withAnimate()
    attach()
    settle()
    stage.height = 400
    resized()
    stage.scrollHeight = 1000
    stage.clientHeight = 400
    finish(animations[0])
    expect(edges()).toBe('bottom')
  })

  it('leaves them as they were while a glide starts and runs: a step\'s outgoing copy never flashes "more below"', () => {
    withAnimate()
    attach()
    settle()
    expect(edges()).toBeNull()
    // A step to a shorter selection: the content shrinks, while the outgoing copy, still fading out over
    // it, holds the body's scrollHeight at the old content's extent.
    stage.height = 200
    stage.clientHeight = 140
    stage.scrollHeight = 600
    resized()
    expect(live()).toHaveLength(1)
    expect(edges()).toBeNull()
    // A scroll during the glide waits for its end too.
    parts.body.dispatchEvent(new Event('scroll'))
    expect(edges()).toBeNull()
    // By the end the copy is gone: the body hides nothing.
    stage.scrollHeight = 140
    finish(animations[0])
    expect(edges()).toBeNull()
  })

  it(`counts no box marked ${GLIDE_IGNORE} as content: the content's own extent says whether more lies below`, () => {
    // The body shows 100–340 of the window; its scrollHeight reaches 600, stretched by an outgoing copy
    // out of the flow, while the content itself ends at 300.
    stage.clientHeight = 240
    stage.scrollHeight = 600
    parts.body.getBoundingClientRect = () => rect(100, 240)
    let contentBottom = 300
    parts.content.getBoundingClientRect = () => rect(contentBottom - 200, 200)
    const copy = document.createElement('div')
    copy.setAttribute(GLIDE_IGNORE, '')
    parts.content.append(copy)
    attach()
    expect(edges()).toBeNull()
    // Content of its own past the body's bottom is still "more below".
    contentBottom = 420
    parts.body.dispatchEvent(new Event('scroll'))
    expect(edges()).toBe('bottom')
    // Unmarked, the same box is content like any other: the scrollHeight decides.
    contentBottom = 300
    copy.removeAttribute(GLIDE_IGNORE)
    parts.body.dispatchEvent(new Event('scroll'))
    expect(edges()).toBe('bottom')
  })

  it('stops reading them on cleanup', () => {
    stage.scrollHeight = 1000
    stage.clientHeight = 400
    attach()
    detach?.()
    detach = null
    stage.scrollTop = 100
    parts.body.dispatchEvent(new Event('scroll'))
    expect(edges()).toBe('bottom')
  })
})
