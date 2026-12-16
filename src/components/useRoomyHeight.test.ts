import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ROOMY_BASE, ROOMY_CAP, ROOMY_MIN_WIDTH, ROOMY_SHARE, roomyHeight, useRoomyHeight } from './useRoomyHeight'

const initial = { height: window.innerHeight, width: window.innerWidth }
const setWindowHeight = (height: number) => {
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: height })
}
const setWindowWidth = (width: number) => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
}
afterEach(() => {
  setWindowHeight(initial.height)
  setWindowWidth(initial.width)
})

// A page whose other content needs little: only the share and the cap decide.
const FREE = 0

describe('roomyHeight', () => {
  it('keeps the configured height on a laptop-size window, whatever that height is', () => {
    // 46% of these windows is under the standard 360px, so nothing grows — a 320px chart included.
    for (const viewport of [720, 768, 782]) {
      expect(roomyHeight(360, FREE, viewport)).toBe(360)
      expect(roomyHeight(320, FREE, viewport)).toBe(320)
    }
  })

  it('takes 46% of a taller window for a standard chart, and grows any other by the same pixels', () => {
    expect([ROOMY_SHARE, ROOMY_BASE]).toEqual([0.46, 360])
    expect(roomyHeight(360, FREE, 1000)).toBe(460)
    expect(roomyHeight(360, FREE, 1080)).toBe(497)
    expect(roomyHeight(320, FREE, 1080)).toBe(320 + 137)
  })

  it('stops at the cap, where a chart still looks like itself', () => {
    expect(ROOMY_CAP).toBe(660)
    expect(roomyHeight(360, FREE, 1440)).toBe(660)
    expect(roomyHeight(360, FREE, 2160)).toBe(660)
    expect(roomyHeight(320, FREE, 2160)).toBe(660)
  })

  it('never takes more than the page has blank, so growing the chart cannot start a scroll', () => {
    // The rest of the page needs 650px: a 1080px window leaves the plot 430, less than its 46%.
    expect(roomyHeight(360, 650, 1080)).toBe(430)
    // No blank at all: the floor, and the page scrolls as it did.
    expect(roomyHeight(360, 650, 1000)).toBe(360)
    expect(roomyHeight(360, 650, 900)).toBe(360)
    // Plenty: the cap decides again.
    expect(roomyHeight(360, 650, 1440)).toBe(660)
  })

  it('keeps the configured height on a window under 1280px wide, however tall', () => {
    expect(ROOMY_MIN_WIDTH).toBe(1280)
    expect(roomyHeight(360, FREE, 1180, 820)).toBe(360)
    expect(roomyHeight(360, FREE, 1440, 1279)).toBe(360)
    expect(roomyHeight(360, FREE, 1440, 1280)).toBe(660)
    expect(roomyHeight(360, FREE, 1440, Number.NaN)).toBe(360)
  })

  it('never shrinks a chart configured taller than the cap, and survives a window with no height', () => {
    expect(roomyHeight(700, FREE, 2160)).toBe(700)
    expect(roomyHeight(360, FREE, Number.NaN)).toBe(360)
    expect(roomyHeight(360, FREE, 0)).toBe(360)
  })
})

describe('useRoomyHeight', () => {
  it('reads the window on mount and follows a resize that moves the height', () => {
    setWindowWidth(1920)
    setWindowHeight(1000)
    const { result } = renderHook(() => useRoomyHeight(360, FREE))
    expect(result.current).toBe(460)
    act(() => {
      setWindowHeight(1440)
      window.dispatchEvent(new Event('resize'))
    })
    expect(result.current).toBe(660)
    act(() => {
      setWindowHeight(700)
      window.dispatchEvent(new Event('resize'))
    })
    expect(result.current).toBe(360)
  })

  it('follows the window across the width where the pages go to one column', () => {
    setWindowWidth(1100)
    setWindowHeight(1200)
    const { result } = renderHook(() => useRoomyHeight(360, FREE))
    expect(result.current).toBe(360)
    act(() => {
      setWindowWidth(1600)
      window.dispatchEvent(new Event('resize'))
    })
    expect(result.current).toBe(552)
  })

  it('renders nothing for a resize that leaves the height where it was', () => {
    setWindowWidth(1920)
    setWindowHeight(700)
    let renders = 0
    const { result } = renderHook(() => {
      renders += 1
      return useRoomyHeight(360, FREE)
    })
    const before = renders
    act(() => {
      // A little taller, but still under the range where the chart grows.
      setWindowHeight(760)
      window.dispatchEvent(new Event('resize'))
    })
    expect(result.current).toBe(360)
    expect(renders).toBe(before)
  })
})
