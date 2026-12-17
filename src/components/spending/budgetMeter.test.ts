import { describe, expect, it } from 'vitest'
import { meterGeometry, meterScale } from './budgetMeter'

// 2026-12-16 secondary tabs §6.1: bullet meters on one dollar scale for the listed rows. Invented figures.
describe('meterScale', () => {
  it('is the largest of every listed row’s spend and budget', () => {
    expect(meterScale([{ spent: 120, budget: 300 }, { spent: 640, budget: 200 }, { spent: 0, budget: 90 }])).toBe(640)
    expect(meterScale([{ spent: 10, budget: 700 }])).toBe(700)
  })

  it('is 0 for an empty list, an all-zero list, and figures that are not numbers or are negative', () => {
    expect(meterScale([])).toBe(0)
    expect(meterScale([{ spent: 0, budget: 0 }])).toBe(0)
    expect(meterScale([{ spent: Number.NaN, budget: Number.NaN }])).toBe(0)
    expect(meterScale([{ spent: -40, budget: 0 }])).toBe(0)
    expect(meterScale([{ spent: Number.NaN, budget: 50 }, { spent: Infinity, budget: 20 }])).toBe(50)
  })
})

describe('meterGeometry', () => {
  it('places an under-budget row: fill at spent / scale, the tick at budget / scale, no split', () => {
    expect(meterGeometry(150, 300, 600)).toEqual({ fill: 25, tick: 50, cut: null })
  })

  it('splits an over-budget fill at the budget, as a share of the fill itself', () => {
    // 400 spent against 100: the first quarter of the fill is within the limit.
    expect(meterGeometry(400, 100, 800)).toEqual({ fill: 50, tick: 12.5, cut: 25 })
  })

  it('draws a zero budget’s whole fill past the limit, its tick at the start', () => {
    expect(meterGeometry(60, 0, 120)).toEqual({ fill: 50, tick: 0, cut: 0 })
  })

  it('draws nothing for nothing spent: the tick alone', () => {
    expect(meterGeometry(0, 200, 400)).toEqual({ fill: 0, tick: 50, cut: null })
  })

  it('reads a row at exactly its budget as within the limit', () => {
    expect(meterGeometry(200, 200, 200)).toEqual({ fill: 100, tick: 100, cut: null })
  })

  it('clamps to the track', () => {
    expect(meterGeometry(900, 300, 600)).toEqual({ fill: 100, tick: 50, cut: expect.closeTo(100 / 3, 9) })
    expect(meterGeometry(-50, 300, 600)).toEqual({ fill: 0, tick: 50, cut: null })
  })

  it('draws nothing on a zero or broken scale, and never NaN', () => {
    expect(meterGeometry(50, 100, 0)).toEqual({ fill: 0, tick: 0, cut: null })
    expect(meterGeometry(50, 100, Number.NaN)).toEqual({ fill: 0, tick: 0, cut: null })
    expect(meterGeometry(Number.NaN, 100, 200)).toEqual({ fill: 0, tick: 50, cut: null })
    expect(meterGeometry(50, Number.NaN, 200)).toEqual({ fill: 25, tick: 0, cut: null })
  })
})
