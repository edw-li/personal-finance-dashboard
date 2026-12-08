import { describe, expect, it } from 'vitest'
import { balancedSplit, groupWeight } from './bracketColumns'

// Estimated pixels, recalibrated for the card layout on a local copy of the production data in Edge
// (2026-12-08 tax-tables redesign): the real cards measured Federal 426, Capital gains 267, State 505 |
// Social Security 720, Medicare 227, Disability 454.
describe('groupWeight', () => {
  it('charges the card — its title, description, column heads and buttons — then each bracket row', () => {
    expect(groupWeight(7)).toBe(147 + 7 * 40)
  })

  it('charges an empty table like a one-row one', () => {
    expect(groupWeight(0)).toBe(147 + 40)
  })

  it("adds the per-worker strip: its divider, the helper, then an earner's own table or the offer to add one", () => {
    // Social Security on a joint return: the helper and two offers.
    expect(groupWeight(2, { helper: true, people: [0, 0] })).toBe(147 + 2 * 40 + 28 + (48 + 30 + 30) + 2 * 10)
    // Disability: one earner's own two-row table, one offer.
    expect(groupWeight(1, { helper: false, people: [2, 0] })).toBe(147 + 40 + 28 + (120 + 2 * 40 + 30) + 10)
    // The measured joint-return cards: Social Security with the helper and two two-row tables 720.5,
    // Disability with one two-row table and one offer 454.2.
    expect(groupWeight(2, { helper: true, people: [2, 2] })).toBe(723)
    expect(groupWeight(1, { helper: false, people: [2, 0] })).toBe(455)
  })
})

// 2026-09-25 polish spec §3.5 (TPC-12d): two independent columns, the order kept whole — per section
// since the 2026-12-08 redesign.
describe('balancedSplit', () => {
  it('splits where the two columns come closest in height, the stack gap counted', () => {
    // The measured sections. Income tax: after Capital gains the columns are 709 vs 505, after Federal
    // 426 vs 788. Payroll taxes: after Social Security 720 vs 697, after Medicare 963 vs 454.
    expect(balancedSplit([426, 267, 505], 16)).toBe(2)
    expect(balancedSplit([720, 227, 454], 16)).toBe(1)
  })

  it('counts a gap per boundary, so a column of many short tables is charged its gaps', () => {
    expect(balancedSplit([40, 10, 10, 10, 10, 10])).toBe(2)
    expect(balancedSplit([40, 10, 10, 10, 10, 10], 20)).toBe(3)
  })

  it('keeps the longer column first on a tie', () => {
    expect(balancedSplit([1, 2, 1])).toBe(2)
  })

  it('leaves fewer than two groups in one column', () => {
    expect(balancedSplit([])).toBe(0)
    expect(balancedSplit([5])).toBe(1)
  })
})
