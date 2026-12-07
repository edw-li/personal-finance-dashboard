import { describe, expect, it } from 'vitest'
import { compReview } from '../../testing/compFixtures'
import {
  EMPTY_CREATE,
  EMPTY_DRAFT,
  checksWaitFor,
  createRequest,
  draftFromReview,
  grantRow,
  isPercentBox,
  isUntouched,
  reviewUpdateBody,
  validateCreate,
  validateReview,
  vestingDraftOf,
  vestingOf,
  withPreset,
} from './reviewDraft'
import type { CreateDraft, ReviewDraft } from './reviewDraft'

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

  it('moves the focal year only with an effective date moved into another year', () => {
    const moved = reviewUpdateBody({ ...draftFromReview(STORED), base_effective_date: '2031-01-05' }, STORED)
    expect(moved.focal_year).toBe(2031)
    // A cleared date keeps the stored year: nothing is sent, so nothing moves.
    const undated = reviewUpdateBody({ ...draftFromReview(STORED), base_effective_date: '' }, STORED)
    expect(undated.base_effective_date).toBeNull()
    expect('focal_year' in undated).toBe(false)
    // A first date on an undated review names its year.
    const dated = reviewUpdateBody(
      { ...draftFromReview({ ...STORED, base_effective_date: null }), base_effective_date: '2030-03-01' },
      { ...STORED, base_effective_date: null },
    )
    expect(dated.focal_year).toBe(2030)
  })

  it('sends no focal year for a notes-only edit, nor a date fixed within its year', () => {
    // An imported row: FY31 by its name and year, dated March 2030. Re-deriving the year from the
    // date on every save would rename it 2030 — and the next import would add "2031 focal" again.
    const imported = { ...STORED, focal_year: 2031 }
    const notes = reviewUpdateBody({ ...draftFromReview(imported), notes: 'letter filed' }, imported)
    expect(notes.notes).toBe('letter filed')
    expect('focal_year' in notes).toBe(false)
    const fixed = reviewUpdateBody({ ...draftFromReview(imported), base_effective_date: '2030-03-04' }, imported)
    expect(fixed.base_effective_date).toBe('2030-03-04')
    expect('focal_year' in fixed).toBe(false)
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

// --- a new review, recorded from its statement -----------------------------------------
// An accelerated focal at a $123.45 conversion price: a $50,000 focal grant (ceil(405.02) =
// 406 RSUs) and a $6,000 special on the 2-year preset (ceil(48.6) = 49). Annual pay 220,000 +
// the focal 50,000 = 270,000.

const STATEMENT: CreateDraft = {
  review: {
    ...EMPTY_DRAFT,
    label: ' FY31 Accelerated Focal ',
    cycle: 'accelerated',
    level: 'Level 5',
    current_base: '$200,000',
    new_base: '220000',
    base_effective_date: '2030-12-01',
    grant_date: '2030-12-11',
    grant_price: '123.45',
    stated_annual_pay: '270000',
    unvested_rsus: '600',
    unvested_value: '74070',
    unvested_as_of: '2030-12-20',
  },
  grants: [
    { ...grantRow(0), label: 'FY31 Focal Grant', rsus: '406', target_value: '$50,000' },
    { ...grantRow(1), label: 'FY31 Special Grant', kind: 'special', rsus: '49', target_value: '6000', preset: 'quarterly_2y', award_id: '  A-2001 ' },
    // Nothing typed: a spare row is dropped, never sent as an empty grant.
    grantRow(2),
  ],
}

const withGrant = (index: number, over: Partial<CreateDraft['grants'][number]>): CreateDraft => ({
  ...STATEMENT,
  grants: STATEMENT.grants.map((row, i) => (i === index ? { ...row, ...over } : row)),
})

describe('createRequest — the body the preview and the save both send', () => {
  it('sends the statement as typed: its units, the preset’s cliff and step, no first vest until one is typed', () => {
    const { body, rows } = createRequest(STATEMENT)
    expect(body).toEqual({
      label: 'FY31 Accelerated Focal',
      cycle: 'accelerated',
      level: 'Level 5',
      base_effective_date: '2030-12-01',
      grant_date: '2030-12-11',
      current_base: '200000',
      new_base: '220000',
      unvested_rsus: '600',
      unvested_value: '74070',
      unvested_as_of: '2030-12-20',
      grant_price: '123.45',
      split_factor: 1,
      stated_annual_pay: '270000',
      notes: null,
      // The server does not derive it: the focal RSUs, specials excluded, in statement units.
      refresh_rsus: '406',
      grants: [
        { label: 'FY31 Focal Grant', kind: 'refresh', shares: 406, grant_value: '50000', first_vest_date: null, cliff_pct: '0.0625', step_pct: '0.0625', award_id: null },
        { label: 'FY31 Special Grant', kind: 'special', shares: 49, grant_value: '6000', first_vest_date: null, cliff_pct: '0.125', step_pct: '0.125', award_id: 'A-2001' },
      ],
    })
    // The year is the server's to derive from the effective date — the key is absent, not null.
    expect('focal_year' in body).toBe(false)
    // Which row each sent grant came from, so the answers land beside the right boxes.
    expect(rows).toEqual([0, 1])
  })

  it('turns a custom vesting’s percents into fractions, digit for digit, and sends a typed first vest', () => {
    const { body } = createRequest(withGrant(0, { preset: 'custom', cliff: '25', step: '6.25', first_vest: '2031-12-10' }))
    expect(body.grants[0]).toMatchObject({ cliff_pct: '0.25', step_pct: '0.0625', first_vest_date: '2031-12-10' })
    // A typed "%" keeps the row in the checks rather than dropping it as half typed.
    const signed = createRequest(withGrant(0, { preset: 'custom', cliff: '12.5%', step: '12.5 %' }))
    expect(signed.rows).toEqual([0, 1])
    expect(signed.body.grants[0]).toMatchObject({ cliff_pct: '0.125', step_pct: '0.125' })
  })

  it('sends a pre-split statement in its own units with the factor beside it', () => {
    const draft: CreateDraft = {
      review: { ...STATEMENT.review, pre_split: true, split_factor: '10', grant_price: '900' },
      grants: [{ ...grantRow(4), label: 'FY26 Grant', rsus: '4', target_value: '3500' }],
    }
    const { body, rows } = createRequest(draft)
    // The server converts: 4 statement shares are 40 today, at $90.
    expect(body).toMatchObject({ split_factor: 10, grant_price: '900', refresh_rsus: '4' })
    expect(body.grants[0].shares).toBe(4)
    expect(rows).toEqual([4])
  })

  it('counts new-hire RSUs as focal and leaves refresh_rsus empty when only specials remain', () => {
    expect(createRequest(withGrant(0, { kind: 'new_hire' })).body.refresh_rsus).toBe('406')
    const specialsOnly: CreateDraft = { ...STATEMENT, grants: [STATEMENT.grants[1]] }
    expect(createRequest(specialsOnly).body.refresh_rsus).toBeNull()
  })

  it('leaves a half-typed row out of the checks rather than guess at it', () => {
    const { body, rows } = createRequest(withGrant(2, { label: 'Half typed' }))
    expect(body.grants.map((g) => g.label)).toEqual(['FY31 Focal Grant', 'FY31 Special Grant'])
    expect(rows).toEqual([0, 1])
  })
})

describe('checksWaitFor — what the live checks need before they can run', () => {
  it('waits for the review name, the current base and the effective date', () => {
    expect(checksWaitFor(EMPTY_CREATE)).toEqual(['review name', 'current base', 'effective date'])
    expect(checksWaitFor(STATEMENT)).toEqual([])
  })

  it('waits for the grant date and conversion price only once a grant is filled in', () => {
    const undated: CreateDraft = { ...STATEMENT, review: { ...STATEMENT.review, grant_date: '', grant_price: ' ' } }
    expect(checksWaitFor(undated)).toEqual(['grant date', 'conversion price'])
    expect(checksWaitFor({ ...undated, grants: [grantRow(0)] })).toEqual([])
  })
})

describe('validateCreate — what a save refuses before a request is spent', () => {
  it('passes a complete statement', () => {
    expect(validateCreate(STATEMENT)).toBeNull()
  })

  it('requires the review name, the current base and the effective date, naming the first missing box', () => {
    expect(validateCreate(EMPTY_CREATE)).toEqual({
      message: 'Review name, current base and effective date are required',
      field: 'comp-review-label',
    })
    expect(validateCreate({ ...STATEMENT, review: { ...STATEMENT.review, base_effective_date: '' } })?.field).toBe(
      'comp-review-effective',
    )
    expect(validateCreate({ ...STATEMENT, review: { ...STATEMENT.review, pre_split: true, split_factor: '2.5' } })?.field).toBe(
      'comp-review-split',
    )
  })

  it('asks a review with grants for its conversion price and grant date — the server’s own sentence', () => {
    expect(validateCreate({ ...STATEMENT, review: { ...STATEMENT.review, grant_price: '' } })).toEqual({
      message: 'A review with grants needs its conversion price and grant date',
      field: 'comp-review-price',
    })
    expect(validateCreate({ ...STATEMENT, review: { ...STATEMENT.review, grant_date: '' } })?.field).toBe('comp-review-grant-date')
  })

  it('refuses a half-typed grant row by its number, caret on the box to fix', () => {
    expect(validateCreate(withGrant(2, { rsus: '12' }))).toEqual({ message: 'Grant 3 needs a name', field: 'comp-review-grant-label-2' })
    for (const rsus of ['', '12.5', '0', '-4', 'ten']) {
      expect(validateCreate(withGrant(0, { rsus }))).toEqual({
        message: "Grant 1's RSUs must be a whole number of at least 1",
        field: 'comp-review-grant-rsus-0',
      })
    }
    expect(validateCreate(withGrant(1, { preset: 'custom', cliff: '', step: '12.5' }))).toEqual({
      message: "Grant 2's cliff and step must be plain percents, like 6.25",
      field: 'comp-review-grant-cliff-1',
    })
    expect(validateCreate(withGrant(1, { preset: 'custom', cliff: '12.5', step: '1e1' }))?.field).toBe('comp-review-grant-step-1')
  })
})

describe('isUntouched — whether there is a draft worth keeping', () => {
  it('reads a fresh form, an extra empty row and a changed kind as nothing typed', () => {
    expect(isUntouched(EMPTY_CREATE)).toBe(true)
    expect(isUntouched({ ...EMPTY_CREATE, grants: [{ ...grantRow(0), kind: 'special' }, grantRow(1)] })).toBe(true)
  })

  it('keeps anything typed, in the review or in a grant', () => {
    expect(isUntouched({ ...EMPTY_CREATE, review: { ...EMPTY_DRAFT, label: 'F' } })).toBe(false)
    expect(isUntouched({ ...EMPTY_CREATE, grants: [{ ...grantRow(0), award_id: 'A' }] })).toBe(false)
  })
})

describe('the vesting boxes — the statement form’s rows and the grants card share them', () => {
  it('opens Custom on the shape it leaves, in the percents its boxes speak', () => {
    expect(withPreset({ preset: 'cliff_1y', cliff: '', step: '' }, 'custom')).toEqual({
      preset: 'custom',
      cliff: '25',
      step: '6.25',
    })
    // Already custom: the typed percents stay; a named preset needs no boxes and ignores them.
    expect(withPreset({ preset: 'custom', cliff: '30', step: '10' }, 'custom')).toEqual({
      preset: 'custom',
      cliff: '30',
      step: '10',
    })
    expect(vestingOf(withPreset({ preset: 'custom', cliff: '30', step: '10' }, 'quarterly_2y'))).toEqual({
      cliff_pct: '0.125',
      step_pct: '0.125',
    })
  })

  it('reads a stored cliff and step as their preset, or as Custom in their own percents', () => {
    expect(vestingDraftOf('0.2500', '0.0625')).toEqual({ preset: 'cliff_1y', cliff: '', step: '' })
    expect(vestingDraftOf('0.3125', '0.0625')).toEqual({ preset: 'custom', cliff: '31.25', step: '6.25' })
    // …and back, digit for digit.
    expect(vestingOf(vestingDraftOf('0.3125', '0.0625'))).toEqual({ cliff_pct: '0.3125', step_pct: '0.0625' })
    expect(vestingOf({ preset: 'custom', cliff: '1e1', step: '6.25' })).toBeNull()
  })

  it('reads a typed percent sign as the box’s own unit, not as a reason to refuse it', () => {
    expect(vestingOf({ preset: 'custom', cliff: '12.5%', step: ' 6.25 % ' })).toEqual({ cliff_pct: '0.125', step_pct: '0.0625' })
    // Only a trailing sign: anything else is still not a plain percent.
    expect(vestingOf({ preset: 'custom', cliff: '%12.5', step: '6.25' })).toBeNull()
    expect(vestingOf({ preset: 'custom', cliff: '12.5%%', step: '6.25' })).toBeNull()
    // The same test answers which box a refusal points at (both forms read it).
    expect(['12.5%', ' 6.25 % ', '31.25'].map(isPercentBox)).toEqual([true, true, true])
    expect(['%12.5', '12.5%%', 'abc', '1e1', ''].map(isPercentBox)).toEqual([false, false, false, false, false])
  })
})
