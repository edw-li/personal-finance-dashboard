import { describe, expect, it } from 'vitest'
import { compReview } from '../../testing/compFixtures'
import { EMPTY_DRAFT, draftFromReview, reviewUpdateBody, validateReview } from './reviewDraft'
import type { ReviewDraft } from './reviewDraft'

// Every figure is invented (the repository is public).

const STORED = compReview({
  id: 7,
  label: 'FY31 Focal',
  cycle: 'accelerated',
  level: 'Level 5',
  focal_year: 2030,
  base_effective_date: '2030-03-01',
  grant_date: '2030-03-12',
  current_base: '100000.00',
  new_base: '110000.00',
  unvested_rsus: '45.5000',
  unvested_value: '40000.00',
  unvested_as_of: '2030-03-20',
  refresh_rsus: '40.0000',
  grant_price: '1000.0000',
  split_factor: 10,
  stated_annual_pay: '150000.00',
  notes: 'raise letter',
})

describe('draftFromReview', () => {
  it('fills every box with the server’s own strings, verbatim', () => {
    expect(draftFromReview(STORED)).toEqual({
      label: 'FY31 Focal',
      cycle: 'accelerated',
      level: 'Level 5',
      current_base: '100000.00',
      new_base: '110000.00',
      base_effective_date: '2030-03-01',
      grant_date: '2030-03-12',
      grant_price: '1000.0000',
      pre_split: true,
      split_factor: '10',
      refresh_rsus: '40.0000',
      stated_annual_pay: '150000.00',
      unvested_rsus: '45.5000',
      unvested_value: '40000.00',
      unvested_as_of: '2030-03-20',
      notes: 'raise letter',
    })
  })

  it('reads an unsplit review as today’s shares, with an empty factor box and empty nulls', () => {
    const draft = draftFromReview(compReview({ id: 8, label: 'FY30 Focal', current_base: '90000.00' }))
    expect(draft.pre_split).toBe(false)
    expect(draft.split_factor).toBe('')
    expect(draft.new_base).toBe('')
    expect(draft.level).toBe('')
  })
})

describe('reviewUpdateBody — the FULL row, an explicit null clears', () => {
  it('sends every column back, a blanked one as null', () => {
    const draft: ReviewDraft = { ...draftFromReview(STORED), new_base: '', notes: '  ', level: '' }
    expect(reviewUpdateBody(draft, STORED)).toEqual({
      label: 'FY31 Focal',
      cycle: 'accelerated',
      level: null,
      focal_year: 2030,
      base_effective_date: '2030-03-01',
      grant_date: '2030-03-12',
      current_base: '100000.00',
      new_base: null,
      unvested_rsus: '45.5000',
      unvested_value: '40000.00',
      unvested_as_of: '2030-03-20',
      refresh_rsus: '40.0000',
      grant_price: '1000.0000',
      split_factor: 10,
      stated_annual_pay: '150000.00',
      notes: null,
    })
  })

  it('moves the focal year with the effective date, and keeps the stored one without a date', () => {
    const moved = reviewUpdateBody({ ...draftFromReview(STORED), base_effective_date: '2031-01-05' }, STORED)
    expect(moved.focal_year).toBe(2031)
    const undated = reviewUpdateBody({ ...draftFromReview(STORED), base_effective_date: '' }, STORED)
    expect(undated).toMatchObject({ focal_year: 2030, base_effective_date: null })
  })

  it('canonicalizes the money boxes (expressions evaluate) and leaves the fine ones verbatim', () => {
    const draft: ReviewDraft = {
      ...draftFromReview(STORED),
      current_base: '$100,500',
      new_base: '=100000*1.1',
      unvested_rsus: '=45+1',
      grant_price: '1,000.5',
    }
    expect(reviewUpdateBody(draft, STORED)).toMatchObject({
      current_base: '100500',
      new_base: '110000.00',
      // A 4dp count must never meet the 2dp evaluator: the text travels for the server to refuse.
      unvested_rsus: '=45+1',
      grant_price: '1000.5',
    })
  })

  it('sends a split factor of 1 when the statement is in today’s shares', () => {
    const draft: ReviewDraft = { ...draftFromReview(STORED), pre_split: false, split_factor: '10' }
    expect(reviewUpdateBody(draft, STORED).split_factor).toBe(1)
  })
})

describe('validateReview — what is refused before a request is spent', () => {
  const valid = draftFromReview(STORED)

  it('passes a complete draft', () => {
    expect(validateReview(valid)).toBeNull()
  })

  it('requires the review name and the current base, naming the box to fix', () => {
    expect(validateReview({ ...valid, label: '  ' })).toEqual({
      message: 'Review name and current base are required',
      field: 'comp-review-label',
    })
    expect(validateReview({ ...valid, current_base: '' })).toEqual({
      message: 'Review name and current base are required',
      field: 'comp-review-current-base',
    })
  })

  it('requires a whole split factor from 1 to 1000 on a pre-split statement', () => {
    for (const factor of ['', '0', '2.5', '1001', 'ten']) {
      expect(validateReview({ ...valid, split_factor: factor })).toEqual({
        message: 'Split factor must be a whole number from 1 to 1000',
        field: 'comp-review-split',
      })
    }
    // Today's shares: the box is hidden and whatever it held is ignored.
    expect(validateReview({ ...valid, pre_split: false, split_factor: 'ten' })).toBeNull()
  })

  it('starts from nothing', () => {
    expect(EMPTY_DRAFT.cycle).toBe('standard')
    expect(validateReview(EMPTY_DRAFT)?.field).toBe('comp-review-label')
  })
})
