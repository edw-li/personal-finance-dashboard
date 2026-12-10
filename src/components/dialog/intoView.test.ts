import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bringIntoView } from './intoView'

// 2026-12-09 dialog polish spec §2.2 (D32). jsdom lays nothing out and has no scrollIntoView: every box
// below is the test's own, and the target's scrollIntoView records what it was asked, and the scroll
// margins the target carried while it was asked.

const innerHeight = window.innerHeight
const innerWidth = window.innerWidth
let target: HTMLButtonElement
let scrollIntoView: ReturnType<typeof vi.fn>
let margins: Array<{ top: string; bottom: string }>
let reduce = false
const extras: HTMLElement[] = []

function box(el: Element, top: number, bottom: number, left = 10, right = 90) {
  el.getBoundingClientRect = () => ({ top, bottom, left, right, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}) }) as DOMRect
}

/** The target's box in the window, top to bottom. */
function at(top: number, bottom: number) {
  box(target, top, bottom)
}

/** The sticky scope row (shell.css .page-frame-scope), its box in the window. */
function scopeRow(top: number, bottom: number): HTMLElement {
  const row = document.createElement('div')
  row.className = 'page-frame-scope'
  box(row, top, bottom, 0, 1280)
  document.body.append(row)
  extras.push(row)
  return row
}

/** The guide companion (guideCompanion.css): fixed at ≤ 1250px or when paused, sticky beside the page otherwise. */
function companion(position: 'fixed' | 'sticky', top: number, bottom: number, left: number, right: number): HTMLElement {
  const panel = document.createElement('aside')
  panel.className = 'guide-companion'
  panel.style.position = position
  box(panel, top, bottom, left, right)
  document.body.append(panel)
  extras.push(panel)
  return panel
}

beforeEach(() => {
  reduce = false
  vi.stubGlobal('matchMedia', (query: string) => ({ get matches() { return query.includes('reduce') && reduce } }))
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
  Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true })
  target = document.createElement('button')
  document.body.append(target)
  margins = []
  scrollIntoView = vi.fn(() => {
    margins.push({ top: target.style.scrollMarginTop, bottom: target.style.scrollMarginBottom })
  })
  target.scrollIntoView = scrollIntoView
})

afterEach(() => {
  target.remove()
  for (const el of extras.splice(0)) el.remove()
  document.documentElement.style.scrollPaddingTop = ''
  Object.defineProperty(window, 'innerHeight', { value: innerHeight, configurable: true })
  Object.defineProperty(window, 'innerWidth', { value: innerWidth, configurable: true })
  vi.unstubAllGlobals()
})

describe('bringIntoView', () => {
  it('leaves a target already in view where it is: the page does not move', () => {
    at(300, 330)
    bringIntoView(target)
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('brings in, by the least distance, a target the page scrolled away below the window', () => {
    at(900, 930)
    bringIntoView(target)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' })
  })

  it('…and one only partly in view', () => {
    at(780, 810)
    bringIntoView(target)
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
  })

  it("counts the scrim's band html's scroll-padding-top describes as out of view", () => {
    document.documentElement.style.scrollPaddingTop = '32px'
    at(20, 50)
    bringIntoView(target)
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    scrollIntoView.mockClear()
    at(40, 70)
    bringIntoView(target)
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('counts a pinned scope row as covering the top: a target under it comes out, clear of the row', () => {
    document.documentElement.style.scrollPaddingTop = '32px'
    // The row is pinned at the top, 64px tall: deeper than the scrim's 32px band.
    scopeRow(0, 64)
    at(40, 70)
    bringIntoView(target)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' })
    // For the one call it borrows reveal.ts's margins: the row's measured height and air above, air below.
    expect(margins).toEqual([{ top: 'calc(var(--sticky-inset, 0px) + 0.75rem)', bottom: '0.75rem' }])
    // …and hands them back at once.
    expect(target.style.scrollMarginTop).toBe('')
    expect(target.style.scrollMarginBottom).toBe('')
    scrollIntoView.mockClear()
    at(70, 100)
    bringIntoView(target)
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('a scope row still in the flow covers nothing, and a target in the row itself is on it, not under it', () => {
    // The page is at its top: the row stands at 120–184, under the page's header.
    scopeRow(120, 184)
    at(60, 90)
    bringIntoView(target)
    expect(scrollIntoView).not.toHaveBeenCalled()
    // Pinned, with the caret back on one of its own controls.
    const row = scopeRow(0, 64)
    row.append(target)
    at(16, 48)
    bringIntoView(target)
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it("counts the guide's bottom sheet as covering the bottom: a target under it comes up above the sheet", () => {
    // ≤ 1250px: fixed along the bottom, 296px tall, right of the 210px nav.
    companion('fixed', 504, 800, 210, 1280)
    box(target, 600, 630, 400, 480)
    bringIntoView(target)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' })
    expect(margins).toEqual([{ top: 'calc(var(--sticky-inset, 0px) + 0.75rem)', bottom: 'calc(296px + 0.75rem)' }])
    expect(target.style.scrollMarginBottom).toBe('')
    scrollIntoView.mockClear()
    // Above the sheet is in view; so is a target in the nav's column, which the sheet does not reach.
    box(target, 440, 470, 400, 480)
    bringIntoView(target)
    box(target, 600, 630, 20, 180)
    bringIntoView(target)
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it("never counts the companion's wide-window column, which stands beside the page", () => {
    companion('sticky', 0, 800, 0, 1280)
    box(target, 600, 630, 400, 480)
    bringIntoView(target)
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('keeps the scroll margins a target states for itself', () => {
    target.style.scrollMarginTop = '40px'
    target.style.scrollMarginBottom = '24px'
    at(900, 930)
    bringIntoView(target)
    expect(margins).toEqual([{ top: '40px', bottom: '24px' }])
    expect(target.style.scrollMarginTop).toBe('40px')
    expect(target.style.scrollMarginBottom).toBe('24px')
  })

  it('leaves a target inside a dialog alone: its body is its scroller, never the page under the scrim', () => {
    const layer = document.createElement('div')
    layer.className = 'dialog-layer'
    layer.append(target)
    document.body.append(layer)
    extras.push(layer)
    at(900, 930)
    bringIntoView(target)
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('brings it in at once under reduced motion', () => {
    reduce = true
    at(-200, -170)
    bringIntoView(target)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'instant' })
  })

  it('leaves a target that is not rendered, and an engine without scrollIntoView, alone', () => {
    at(0, 0)
    target.getBoundingClientRect = () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    bringIntoView(target)
    expect(scrollIntoView).not.toHaveBeenCalled()
    const bare = document.createElement('span')
    expect(() => bringIntoView(bare)).not.toThrow()
  })
})
