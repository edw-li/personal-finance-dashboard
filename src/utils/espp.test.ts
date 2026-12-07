import { describe, expect, it } from 'vitest'
import { ACME_WATCH } from '../testing/esppPolicyFixtures'
import {
  ESPP_RATE_RANGE,
  PURCHASE_COST_HINT,
  anniversary,
  differsByMoreThanHalfCent,
  firstQualifyingDay,
  isPlanRate,
  resetWatchSentence,
} from './espp'

const below = ACME_WATCH.below_subscription!

describe('firstQualifyingDay — rule H, the four cases of spec §2', () => {
  it.each([
    // max(2032-09-03, 2032-08-29) + 1
    ['2031-08-29', '2030-09-03', '2032-09-04'],
    // max(2032-09-03, 2033-02-27) + 1
    ['2032-02-27', '2030-09-03', '2033-02-28'],
    // max(2033-09-02, 2033-02-28) + 1 — the Feb 29 purchase's anniversary is Feb 28
    ['2032-02-29', '2031-09-02', '2033-09-03'],
    // max(2032-03-01, 2033-02-28) + 1
    ['2032-02-29', '2030-03-01', '2033-03-01'],
  ])('purchase %s, grant %s → %s', (purchase, grant, expected) => {
    expect(firstQualifyingDay(purchase, grant)).toBe(expected)
  })
})

describe('anniversary', () => {
  it('lands a Feb 29 on Feb 28 in a non-leap year, and keeps it in a leap year', () => {
    expect(anniversary('2032-02-29', 1)).toBe('2033-02-28')
    expect(anniversary('2032-02-29', 4)).toBe('2036-02-29')
    expect(anniversary('2030-09-03', 2)).toBe('2032-09-03')
  })
})

describe('differsByMoreThanHalfCent — a chip never offers a no-op', () => {
  it('compares 5dp prices exactly, in either direction', () => {
    expect(differsByMoreThanHalfCent('95.60000', '95.20000')).toBe(true)
    expect(differsByMoreThanHalfCent('104.50000', '104.505')).toBe(false) // exactly half a cent
    expect(differsByMoreThanHalfCent('104.50000', '104.49')).toBe(true)
    expect(differsByMoreThanHalfCent('96.80000', '96.80')).toBe(false)
  })
})

describe('isPlanRate — 0, or 1–25 on the human scale (spec §7)', () => {
  it('accepts the plan range and not participating', () => {
    for (const ok of ['0', '1', '25', '12.5']) expect(isPlanRate(ok), ok).toBe(true)
    for (const bad of ['0.5', '25.01', '30']) expect(isPlanRate(bad), bad).toBe(false)
  })

  it('words the refusal as the server does', () => {
    expect(ESPP_RATE_RANGE).toBe('ESPP contributions are 1–25% of eligible pay — or 0 to not participate')
  })
})

describe('the reset-watch banner sentence (spec §5)', () => {
  it('says what the watch saw and whose rule decides', () => {
    // The quote crosses the wire at its column's 4dp ('92.1000'); the sentence prints money.
    expect(resetWatchSentence('ACME', below)).toBe(
      "ACME $92.10 is below your $104.50 subscription price. If the Feb 27, 2032 purchase closes below it, the plan's reset rule may move you to the next offering — check your plan's price-reset page.",
    )
    expect(resetWatchSentence(null, below).startsWith('The quote $92.10 is below')).toBe(true)
  })
})

describe('PURCHASE_COST_HINT (spec §11)', () => {
  it('says what the column is, and what the tax basis adds', () => {
    expect(PURCHASE_COST_HINT).toBe(
      "What the 1099-B reports as basis. Your tax basis adds the sale's ordinary income — Form 8949 adjusts it; Form 3922 records the purchase.",
    )
  })
})
