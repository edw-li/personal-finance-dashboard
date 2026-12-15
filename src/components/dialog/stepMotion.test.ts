import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EASE_OUT, MOTION_MS } from '../../theme/motion'
import { STEP_TRAVEL_PX, stepWithMotion } from './stepMotion'

// 2026-12-09 dialog polish spec §3.1 (D44). jsdom has no Web Animations and no layout: `animate` is stubbed to record
// what each step asks for, and the stage's and host's boxes are stubbed per test.

interface Recorded {
  target: Element
  keyframes: Keyframe[]
  options: KeyframeAnimationOptions
  cancel: ReturnType<typeof vi.fn>
  onfinish: (() => void) | null
}
let recorded: Recorded[] = []
const animationsOf = (target: Element) => recorded.filter((animation) => animation.target === target)

let stage: HTMLElement
let host: HTMLElement
/** The stage's height as the layout would report it: before the commit, then after it. */
let heights: { before: number; after: number }
let committed = false

function figure(root: ParentNode = host) {
  return root.querySelector('.figure')?.textContent
}
/** The explain dialog's content in miniature: a polite figure, a field the reader typed in, an id. */
function mountStage(): void {
  stage = document.createElement('div')
  stage.className = 'explain-stage'
  host = document.createElement('div')
  host.innerHTML = '<article id="pin-aug"><p class="figure" aria-live="polite">$200.00</p><input aria-label="Note"></article>'
  ;(host.querySelector('input') as HTMLInputElement).value = 'Typed'
  stage.appendChild(host)
  document.body.appendChild(stage)
  committed = false
  heights = { before: 240, after: 240 }
  vi.spyOn(stage, 'getBoundingClientRect').mockImplementation(() => ({ height: committed ? heights.after : heights.before } as DOMRect))
  vi.spyOn(host, 'getBoundingClientRect').mockImplementation(() => ({ width: 336 } as DOMRect))
}
/** The next selection's render, as ChartCard's inspect commits it. */
const toSeptember = () => {
  committed = true
  ;(host.querySelector('.figure') as HTMLElement).textContent = '$300.00'
}
const copies = () => Array.from(stage.querySelectorAll<HTMLElement>('.step-copy'))

beforeEach(() => {
  recorded = []
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    writable: true,
    value(this: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
      const animation: Recorded = { target: this, keyframes, options, cancel: vi.fn(), onfinish: null }
      recorded.push(animation)
      return animation
    },
  })
  mountStage()
})
afterEach(() => {
  // The stub never finishes on its own. Release each step and its fallback timer
  // before jsdom tears down the window that owns it.
  for (const animation of recorded) animation.onfinish?.()
  delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('stepWithMotion (spec §3.1, D44)', () => {
  it('lays a still copy of the outgoing content over the stage, then commits the new one at once', () => {
    stepWithMotion(host, 1, toSeptember)
    expect(figure()).toBe('$300.00')
    const [copy] = copies()
    expect(copies()).toHaveLength(1)
    expect(copy.parentElement).toBe(stage)
    expect(figure(copy)).toBe('$200.00')
    expect((copy.querySelector('input') as HTMLInputElement).value).toBe('Typed')
    // Still: no dialog, no lookup, no caret, no pointer, no voice.
    expect(copy.getAttribute('aria-hidden')).toBe('true')
    expect(copy.hasAttribute('inert')).toBe(true)
    expect(copy.querySelector('[id]')).toBeNull()
    // Nothing to scroll to: the dialog measures its scroll shadows without it (the glide's GLIDE_IGNORE).
    expect(copy.getAttribute('data-glide-ignore')).toBe('')
    expect(copy.querySelector('[aria-live]')).toBeNull()
    expect(copy.classList.contains('is-leaving')).toBe(false)
    expect(copy.style.getPropertyValue('position')).toBe('absolute')
    expect(copy.style.getPropertyValue('inset-block-start')).toBe('0')
    expect(copy.style.getPropertyValue('inset-inline-start')).toBe('0')
    expect(copy.style.getPropertyValue('width')).toBe('336px')
    expect(copy.style.getPropertyValue('pointer-events')).toBe('none')
    // Transparent at rest: only its animation shows it.
    expect(copy.style.getPropertyValue('opacity')).toBe('0')
    // The live content keeps its id and its voice.
    expect(host.querySelector('#pin-aug .figure')?.getAttribute('aria-live')).toBe('polite')
  })

  it('› goes forward: the copy leaves to the left as the new content enters from the right, over --t-xfade, no fill', () => {
    stepWithMotion(host, 1, toSeptember)
    const [copy] = copies()
    const [out] = animationsOf(copy)
    const [into] = animationsOf(host)
    expect(out.keyframes).toEqual([{ opacity: 1, translate: 'none' }, { opacity: 0, translate: `-${STEP_TRAVEL_PX}px 0` }])
    expect(into.keyframes).toEqual([{ opacity: 0, translate: `${STEP_TRAVEL_PX}px 0` }, { opacity: 1, translate: 'none' }])
    for (const options of [out.options, into.options]) {
      expect(options).toEqual({ duration: MOTION_MS.xfade, easing: EASE_OUT })
      expect(options.fill).toBeUndefined()
    }
    expect(STEP_TRAVEL_PX).toBe(12)
  })

  it('‹ goes back: the mirror', () => {
    stepWithMotion(host, -1, toSeptember)
    const [out] = animationsOf(copies()[0])
    const [into] = animationsOf(host)
    expect(out.keyframes.at(-1)).toEqual({ opacity: 0, translate: '12px 0' })
    expect(into.keyframes[0]).toEqual({ opacity: 0, translate: '-12px 0' })
  })

  it('never queues: a step during a step cancels both animations, drops the old copy and starts from what is on screen', () => {
    stepWithMotion(host, 1, toSeptember)
    const first = [...recorded]
    // Mid-entrance, the content stands part-faded and part-way in (the computed style reads the running animation).
    vi.spyOn(window, 'getComputedStyle').mockImplementation(() => ({ opacity: '0.4', translate: '7.2px' } as CSSStyleDeclaration))
    stepWithMotion(host, 1, () => { (host.querySelector('.figure') as HTMLElement).textContent = '$410.00' })
    for (const animation of first) expect(animation.cancel).toHaveBeenCalledTimes(1)
    expect(copies()).toHaveLength(1)
    const [copy] = copies()
    expect(figure(copy)).toBe('$300.00')
    expect(figure()).toBe('$410.00')
    expect(animationsOf(copy)[0].keyframes[0]).toEqual({ opacity: 0.4, translate: '7.2px' })
    // A third, from rest after the second ends, starts whole and in place again.
    animationsOf(copy)[0].onfinish?.()
    expect(copies()).toHaveLength(0)
    vi.mocked(window.getComputedStyle).mockRestore()
    stepWithMotion(host, -1, toSeptember)
    expect(animationsOf(copies()[0])[0].keyframes[0]).toEqual({ opacity: 1, translate: 'none' })
  })

  it("glides a shorter selection's copy down with the dialog, clipped, so it never hangs below the edge", () => {
    heights = { before: 300, after: 220 }
    stepWithMotion(host, 1, toSeptember)
    const [copy] = copies()
    const height = animationsOf(copy).find((animation) => 'height' in animation.keyframes[0])
    expect(height?.keyframes).toEqual([{ height: '300px' }, { height: '220px' }])
    expect(height?.options).toEqual({ duration: MOTION_MS.glide, easing: EASE_OUT })
    expect(copy.style.getPropertyValue('height')).toBe('220px')
    expect(copy.style.getPropertyValue('overflow')).toBe('hidden')
  })

  it('leaves a copy that fits its own height when the new selection is as tall or taller', () => {
    heights = { before: 220, after: 300 }
    stepWithMotion(host, 1, toSeptember)
    const [copy] = copies()
    expect(animationsOf(copy).some((animation) => 'height' in animation.keyframes[0])).toBe(false)
    expect(copy.style.getPropertyValue('height')).toBe('')
    expect(copy.style.getPropertyValue('overflow')).toBe('')
  })

  it('takes the copy away when its fade ends — or by the clock, if the end never reports', () => {
    stepWithMotion(host, 1, toSeptember)
    const out = animationsOf(copies()[0])[0]
    out.onfinish?.()
    expect(copies()).toHaveLength(0)
    expect(out.cancel).toHaveBeenCalled()
    vi.useFakeTimers()
    stepWithMotion(host, 1, toSeptember)
    expect(copies()).toHaveLength(1)
    vi.advanceTimersByTime(Math.max(MOTION_MS.xfade, MOTION_MS.glide) + 49)
    expect(copies()).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(copies()).toHaveLength(0)
  })

  it('commits alone under reduced motion: no copy, nothing moves', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }))
    stepWithMotion(host, 1, toSeptember)
    expect(figure()).toBe('$300.00')
    expect(copies()).toHaveLength(0)
    expect(recorded).toEqual([])
  })

  it('commits alone without Web Animations (jsdom), or for a host on no stage', () => {
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
    stepWithMotion(host, 1, toSeptember)
    expect(figure()).toBe('$300.00')
    expect(copies()).toHaveLength(0)
    const loose = document.createElement('div')
    const commit = vi.fn()
    stepWithMotion(loose, 1, commit)
    expect(commit).toHaveBeenCalledTimes(1)
  })

  it('takes its copy with it when the commit throws, or takes the stage away', () => {
    expect(() => stepWithMotion(host, 1, () => { throw new Error('render failed') })).toThrow('render failed')
    expect(copies()).toHaveLength(0)
    stepWithMotion(host, 1, () => stage.remove())
    expect(stage.querySelector('.step-copy')).toBeNull()
    expect(recorded).toEqual([])
  })
})
