import { describe, expect, it } from 'vitest'
import type { ReconciliationRow } from '../../types/api'
import { balanceFace, effectBar, effectScale, sharedPaycheckDetail, trackGeometry } from './withholdingTrack'

// Invented figures only. The track is display geometry on the server's own strings (2026-12-16
// secondary tabs spec §1.2): ratios for widths and positions, never a printed figure.

const kinds = (geometry: ReturnType<typeof trackGeometry>) =>
  geometry?.segments.map((segment) => [segment.kind, segment.grow])

describe('trackGeometry (spec §1.2)', () => {
  it('draws an owing year as so far, to come, and the outlined gap, on the liability’s scale', () => {
    const geometry = trackGeometry({ liability: '1000.00', ytd: '600.00', projected: '800.00', harbor: '900.00' })
    expect(kinds(geometry)).toEqual([['sofar', 600], ['tocome', 200], ['gap', 200]])
    // Only a refund marks the liability inside the bar: an owing bar ends at it.
    expect(geometry?.liabilityTick).toBeNull()
    expect(geometry?.harbor).toEqual({ pct: 90, side: 'left' })
  })

  it('draws a refund past the liability in green, solid where withheld and dim where to come', () => {
    // Withheld so far is still under the liability: the green part is all still to come.
    const under = trackGeometry({ liability: '800.00', ytd: '500.00', projected: '1000.00', harbor: null })
    expect(kinds(under)).toEqual([['sofar', 500], ['tocome', 300], ['over-tocome', 200]])
    expect(under?.liabilityTick).toBe(80)
    expect(under?.harbor).toBeNull()
    // Withheld so far already passed it: the solid part splits at the liability.
    const past = trackGeometry({ liability: '400.00', ytd: '700.00', projected: '1000.00', harbor: null })
    expect(kinds(past)).toEqual([['sofar', 400], ['over-sofar', 300], ['over-tocome', 300]])
    expect(past?.liabilityTick).toBe(40)
  })

  it('draws an even year as two segments and no tick', () => {
    const geometry = trackGeometry({ liability: '1000.00', ytd: '250.00', projected: '1000.00', harbor: null })
    expect(kinds(geometry)).toEqual([['sofar', 250], ['tocome', 750]])
    expect(geometry?.liabilityTick).toBeNull()
  })

  it('leaves out a segment with nothing in it', () => {
    // Every check is in: nothing is still to come.
    const geometry = trackGeometry({ liability: '1000.00', ytd: '800.00', projected: '800.00', harbor: null })
    expect(kinds(geometry)).toEqual([['sofar', 800], ['gap', 200]])
  })

  // The roomier side of the tick: right of it in the first half of the track, left of it from the
  // middle on (spec §1.2, as amended after the browser pass).
  it('sets the harbor label right of a tick in the first half of the track', () => {
    expect(trackGeometry({ liability: '1000.00', ytd: '0', projected: '500.00', harbor: '490.00' })?.harbor)
      .toEqual({ pct: 49, side: 'right' })
    expect(trackGeometry({ liability: '1000.00', ytd: '0', projected: '500.00', harbor: '500.00' })?.harbor)
      .toEqual({ pct: 50, side: 'left' })
  })

  it('clamps every position to the track', () => {
    // A prior-year harbor can sit past both the liability and the withholding.
    const beyond = trackGeometry({ liability: '1000.00', ytd: '100.00', projected: '900.00', harbor: '1500.00' })
    expect(beyond?.harbor).toEqual({ pct: 100, side: 'left' })
    const below = trackGeometry({ liability: '1000.00', ytd: '100.00', projected: '900.00', harbor: '-5.00' })
    expect(below?.harbor).toEqual({ pct: 0, side: 'right' })
    // A year-to-date figure past the projection (never on the wire) cannot overdraw the bar.
    const over = trackGeometry({ liability: '1000.00', ytd: '950.00', projected: '900.00', harbor: null })
    expect(kinds(over)).toEqual([['sofar', 900], ['gap', 100]])
  })

  it('draws nothing when the engine refused the year, or there is nothing to scale', () => {
    expect(trackGeometry({ liability: null, ytd: '100.00', projected: '200.00', harbor: '50.00' })).toBeNull()
    expect(trackGeometry({ liability: '0.00', ytd: '0.00', projected: '0.00', harbor: null })).toBeNull()
  })
})

describe('effectBar (spec §1.6)', () => {
  it('points a lowering line down (left) and a raising one up (right), on the table’s scale', () => {
    expect(effectBar('-250.00', 1000)).toEqual({ side: 'down', pct: 25 })
    expect(effectBar('1000.00', 1000)).toEqual({ side: 'up', pct: 100 })
  })

  it('draws no bar under half a dollar, where the figure reads “no change”', () => {
    expect(effectBar('0.49', 1000)).toBeNull()
    expect(effectBar('-0.49', 1000)).toBeNull()
    expect(effectBar('0.00', 0)).toBeNull()
    expect(effectBar('0.50', 1000)).toEqual({ side: 'up', pct: 0.05 })
  })

  it('never draws past its half', () => {
    expect(effectBar('-3000.00', 1000)).toEqual({ side: 'down', pct: 100 })
  })

  it('scales on the largest absolute effect in the table', () => {
    expect(effectScale([{ tax_effect: '-738.00' }, { tax_effect: '2158.10' }, { tax_effect: '0.00' }])).toBe(2158.1)
    expect(effectScale([])).toBe(0)
  })
})

const FACTS = {
  typed_pay_periods: null,
  typed_checkpoint: null,
  projected_checks: 12,
  projected_from: '2026-07-15',
  capped_at: null,
  future_vest_income: null,
  quote_tolerance: null,
  reference_price: null,
  reference_date: null,
}

function row(over: Partial<ReconciliationRow> = {}): ReconciliationRow {
  return {
    key: 'salary',
    person_id: 3,
    person_name: 'Robin',
    label: 'Salary wages',
    source: 'paycheck',
    typed: '1000.00',
    typed_keys: ['annual_salary'],
    projected: '1200.00',
    difference: '200.00',
    tax_effect: '60.00',
    flagged: false,
    facts: FACTS,
    apply: null,
    ...over,
  }
}

describe('sharedPaycheckDetail (spec §1.6)', () => {
  it('returns the projection detail every paycheck row of a person shares', () => {
    const rows = [row(), row({ key: 'hsa', label: 'HSA (paycheck)' }), row({ key: 'trad_401k', label: 'Traditional 401(k)' })]
    expect(sharedPaycheckDetail(rows, 2026)).toBe('12 checks from Jul 15')
  })

  it('ignores the rows another record projects', () => {
    const rows = [row(), row({ key: 'rsu', source: 'comp', label: 'RSU income' })]
    expect(sharedPaycheckDetail(rows, 2026)).toBe('12 checks from Jul 15')
  })

  it('returns null when the paycheck rows disagree, or have no detail, or there are none', () => {
    const capped = row({ key: 'trad_401k', facts: { ...FACTS, capped_at: '24500.00' } })
    expect(sharedPaycheckDetail([row(), capped], 2026)).toBeNull()
    expect(sharedPaycheckDetail([row({ facts: { ...FACTS, projected_checks: null } })], 2026)).toBeNull()
    expect(sharedPaycheckDetail([row({ key: 'rsu', source: 'comp' })], 2026)).toBeNull()
    expect(sharedPaycheckDetail([], 2026)).toBeNull()
  })
})

describe('balanceFace', () => {
  it('reads owing, refund, even and refused', () => {
    expect(balanceFace('12.50')).toEqual({ amount: 12.5, tone: 'negative', direction: 'up', words: 'to pay at filing' })
    expect(balanceFace('-12.50')).toEqual({ amount: -12.5, tone: 'positive', direction: 'down', words: 'refund expected' })
    expect(balanceFace('0.00')).toEqual({ amount: 0, tone: 'neutral', direction: undefined, words: 'dead even' })
    expect(balanceFace(null)).toEqual({ amount: null, tone: 'neutral', direction: undefined, words: 'no liability to compare' })
  })
})
