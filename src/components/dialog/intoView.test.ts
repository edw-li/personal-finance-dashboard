import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bringIntoView } from './intoView'

// 2026-12-09 dialog polish spec §2.2 (D32). jsdom lays nothing out and has no scrollIntoView: the
// target's box and its scrollIntoView are the test's own.

const innerHeight = window.innerHeight
let target: HTMLButtonElement
let scrollIntoView: ReturnType<typeof vi.fn>
let reduce = false

/** The target's box in the window, top to bottom. */
function at(top: number, bottom: number) {
  target.getBoundingClientRect = () => ({ top, bottom, left: 10, right: 90, width: 80, height: bottom - top, x: 10, y: top, toJSON: () => ({}) }) as DOMRect
}

beforeEach(() => {
  reduce = false
  vi.stubGlobal('matchMedia', (query: string) => ({ get matches() { return query.includes('reduce') && reduce } }))
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
  target = document.createElement('button')
  document.body.append(target)
  scrollIntoView = vi.fn()
  target.scrollIntoView = scrollIntoView
})

afterEach(() => {
  target.remove()
  document.documentElement.style.scrollPaddingTop = ''
  Object.defineProperty(window, 'innerHeight', { value: innerHeight, configurable: true })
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

  it("counts the sticky band html's scroll-padding-top describes as out of view", () => {
    document.documentElement.style.scrollPaddingTop = '32px'
    at(20, 50)
    bringIntoView(target)
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    scrollIntoView.mockClear()
    at(40, 70)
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
