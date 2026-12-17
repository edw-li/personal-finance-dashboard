import { describe, expect, it } from 'vitest'
import { placeRowMenu } from './rowMenuPlacement'

// RowActions' fixed-position fallback where CSS anchor positioning is missing (2026-12-16 secondary tabs UX
// spec §3.2). The viewport is documentElement's clientWidth / clientHeight: scrollbars excluded.
describe('placeRowMenu', () => {
  const viewport = { width: 1000, height: 800 }
  const anchor = { top: 100, bottom: 128, left: 900, right: 928 }

  it('opens under the kebab, its right edge on the kebab’s', () => {
    expect(placeRowMenu(anchor, { width: 150, height: 90 }, viewport)).toEqual({ top: 132, left: 778 })
  })

  it('flips above the kebab when there is no room below and room above', () => {
    const low = { top: 740, bottom: 768, left: 900, right: 928 }
    expect(placeRowMenu(low, { width: 150, height: 90 }, viewport)).toEqual({ top: 646, left: 778 })
  })

  it('stays below when neither side has room, and keeps inside the viewport’s left edge', () => {
    const left = { top: 100, bottom: 128, left: 4, right: 32 }
    expect(placeRowMenu(left, { width: 150, height: 90 }, viewport)).toEqual({ top: 132, left: 8 })
    const tall = placeRowMenu({ top: 300, bottom: 328, left: 900, right: 928 }, { width: 150, height: 600 }, viewport)
    expect(tall.top).toBe(332)
  })

  it('keeps inside the viewport’s right edge', () => {
    const wide = placeRowMenu({ top: 100, bottom: 128, left: 990, right: 1018 }, { width: 150, height: 90 }, viewport)
    expect(wide.left).toBe(1000 - 8 - 150)
  })

  it('pins a menu taller than the viewport to the top margin', () => {
    expect(placeRowMenu(anchor, { width: 150, height: 790 }, viewport).top).toBe(8)
    expect(placeRowMenu({ top: 700, bottom: 728, left: 900, right: 928 }, { width: 150, height: 900 }, viewport).top).toBe(8)
  })

  it('measures against the viewport it is given — a scrollbar-free clientHeight flips sooner than innerHeight', () => {
    const near = { top: 680, bottom: 708, left: 900, right: 928 }
    // 712 + 90 = 802: past an 800 viewport (with the 8px margin), within an 815 one.
    expect(placeRowMenu(near, { width: 150, height: 90 }, { width: 1000, height: 815 }).top).toBe(712)
    expect(placeRowMenu(near, { width: 150, height: 90 }, viewport).top).toBe(586)
  })
})
