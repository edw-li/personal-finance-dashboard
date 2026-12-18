import { describe, expect, it } from 'vitest'
import { SPLIT_KINDS, isShareSplit, sharesRefusal, splitKindLabel } from './split'

// The split vocabulary: the contribution kinds the 401(k) dialog offers, and the two halves of a split
// by ESPP shares, which it never offers.

describe('splitKindLabel', () => {
  it('names the contribution kinds and the two share kinds in the reader’s words', () => {
    expect(splitKindLabel('pre_tax')).toBe('Traditional contributions')
    expect(splitKindLabel('espp')).toBe('ESPP shares')
    expect(splitKindLabel('rest')).toBe('Everything else')
  })

  it('keeps the share kinds out of the contribution split’s list', () => {
    expect(SPLIT_KINDS.map((kind) => kind.value)).toEqual(['pre_tax', 'roth', 'after_tax', 'employer_match', 'none'])
  })
})

describe('isShareSplit', () => {
  it('is exactly two members, one ESPP and one everything else, in either order', () => {
    expect(isShareSplit([{ account_id: 1, kind: 'espp' }, { account_id: 2, kind: 'rest' }])).toBe(true)
    expect(isShareSplit([{ account_id: 2, kind: 'rest' }, { account_id: 1, kind: 'espp' }])).toBe(true)
  })

  it('is not three members, two of one kind, a share kind mixed with a contribution kind, or none', () => {
    expect(isShareSplit([
      { account_id: 1, kind: 'espp' }, { account_id: 2, kind: 'rest' }, { account_id: 3, kind: 'rest' },
    ])).toBe(false)
    expect(isShareSplit([{ account_id: 1, kind: 'espp' }, { account_id: 2, kind: 'espp' }])).toBe(false)
    expect(isShareSplit([{ account_id: 1, kind: 'espp' }, { account_id: 2, kind: 'pre_tax' }])).toBe(false)
    expect(isShareSplit([{ account_id: 1, kind: 'pre_tax' }, { account_id: 2, kind: 'employer_match' }])).toBe(false)
    expect(isShareSplit([])).toBe(false)
  })
})

describe('sharesRefusal', () => {
  it('asks for each account, then for two different ones', () => {
    expect(sharesRefusal('', '')).toBe('Choose an account for the ESPP shares.')
    expect(sharesRefusal('21', '')).toBe('Choose an account for everything else.')
    expect(sharesRefusal('21', '21')).toBe('The two accounts must be different.')
    expect(sharesRefusal('21', '13')).toBeNull()
  })
})
