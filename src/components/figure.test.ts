import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { QUIET_SCALE, figureWidthCh } from './figure'

const CSS = readFileSync(path.join(__dirname, 'rollingFigure.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')

describe('figureWidthCh', () => {
  it('counts a figure the way the tile draws it: the sign and the cents stepped back', () => {
    // "$" quiet (0.62) and raised (0.1), "1,234" five full places, ".50" three quiet ones.
    expect(figureWidthCh('$1,234.50')).toBeCloseTo(0.72 + 5 + 3 * QUIET_SCALE, 6)
    // A minus leads at full size.
    expect(figureWidthCh('-$1,234.50')).toBeCloseTo(1 + 0.72 + 5 + 3 * QUIET_SCALE, 6)
    // A rate's tail steps back with its cents.
    expect(figureWidthCh('$12.00/yr')).toBeCloseTo(0.72 + 2 + 6 * QUIET_SCALE, 6)
  })

  it('keeps full size where the tile does: a compact amount, a percentage, words', () => {
    expect(figureWidthCh('$1.25M')).toBeCloseTo(0.72 + 1 + 3 + 1, 6)
    expect(figureWidthCh('92.4%')).toBe(5)
    expect(figureWidthCh('Dec 15, 2026')).toBe(12)
    expect(figureWidthCh('—')).toBe(1)
  })

  it('steps back as far as the stylesheet does', () => {
    expect(CSS).toContain(`.figure-ink .is-quiet { font-size: ${QUIET_SCALE}em;`)
    expect(CSS).toContain('.figure-ink .is-raised { margin-right: 0.06em;')
  })
})
