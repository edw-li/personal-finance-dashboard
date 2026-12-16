// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { contour, ease, offset } from './distance'

describe('screen-space chart pacing', () => {
  it('spends 5/8 of the time on the steep 3-4-5 segment and 3/8 on the flat one', () => {
    const at = contour([new Float32Array([0, 0, 3, 0, 6, 4])], 0, 6)!
    expect(at(0)).toBe(0)
    expect(at(3 / 8)).toBeCloseTo(3)
    expect(at(0.5)).toBeCloseTo(3.6)
    expect(at(1)).toBe(6)
  })

  it('measures the visible portion and averages the lengths of overlapping comparisons', () => {
    const steep = [0, 0, 3, 0, 6, 4]
    expect(contour([steep], 1, 6)!(2 / 7)).toBeCloseTo(3)
    expect(contour([steep, [0, 9, 6, 9]], 0, 6)!(3 / 7)).toBeCloseTo(3)
  })

  it('preserves gaps, including missing endpoints, without measuring an invented diagonal', () => {
    const at = contour([[0, NaN, 2, 1, 3, 1, 4, NaN, 6, 100, 9, 104]], 0, 9)!
    expect(at(6 / 11)).toBeCloseTo(6)
    expect(at(8.5 / 11)).toBeCloseTo(7.5)
    expect(contour([[0, NaN, 3, NaN]], 0, 3)).toBeNull()
  })

  it('declines singular, vertical and reversed layouts', () => {
    expect(contour([[1, 2]], 1, 1)).toBeNull()
    expect(contour([[0, 0, 2, 2, 2, 6]], 0, 3)).toBeNull()
    expect(contour([[2, 0, 1, 1]], 0, 4)).toBeNull()
  })

  it('eases only the ends and bounds even the last start in a large chart', () => {
    expect(ease(-1)).toBe(0)
    expect(ease(0.25)).toBeLessThan(0.25)
    expect(ease(0.5)).toBeCloseTo(0.5)
    expect(ease(0.75)).toBeGreaterThan(0.75)
    expect(ease(1.5)).toBe(1)
    expect(offset(0, 1, 120, 40)).toBe(0)
    expect(offset(2, 3, 120, 40)).toBe(80)
    expect(offset(499, 500, 120, 40)).toBeCloseTo(120)
  })
})
