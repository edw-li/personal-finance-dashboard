import { describe, expect, it } from 'vitest'
import { compReview } from '../../testing/compFixtures'
import type { ReviewGrantPreviewOut, RsuCheckOut, UnvestedCheckOut } from '../../types/api'
import {
  CYCLE_LABELS,
  CYCLES,
  KIND_LABELS,
  KINDS,
  PRESET_OPTIONS,
  VESTING_PRESETS,
  annualPayText,
  checksWaitText,
  cycleBadge,
  grantName,
  preSplitNote,
  presetFor,
  previewGrantText,
  previewVestText,
  reviewCheckSummary,
  rsuCheckText,
  savedRsuCheckText,
  sortReviews,
  statementRsuCheck,
  unvestedCheckText,
  unvestedPartText,
} from './reviewFormat'

// Every figure here is invented (the repository is public).

describe('vesting presets', () => {
  it('maps cliff/step pairs to the named presets and anything else to custom', () => {
    expect(presetFor('0.0625', '0.0625')).toBe('quarterly_4y')
    expect(presetFor('0.2500', '0.0625')).toBe('cliff_1y')
    expect(presetFor('0.125', '0.1250')).toBe('quarterly_2y')
    expect(presetFor('0.1', '0.05')).toBe('custom')
    expect(VESTING_PRESETS.quarterly_2y).toEqual({ label: '2 years, quarterly', cliff: '0.125', step: '0.125' })
  })

  it('names each preset in words', () => {
    expect(Object.values(VESTING_PRESETS).map((p) => p.label)).toEqual([
      '4 years, quarterly',
      '1-year cliff, then quarterly',
      '2 years, quarterly',
    ])
  })

  it('offers the presets, then Custom, as one select — the statement form and the grants card alike', () => {
    expect(PRESET_OPTIONS).toEqual([
      { id: 'quarterly_4y', label: '4 years, quarterly' },
      { id: 'cliff_1y', label: '1-year cliff, then quarterly' },
      { id: 'quarterly_2y', label: '2 years, quarterly' },
      { id: 'custom', label: 'Custom' },
    ])
  })
})

describe('labels', () => {
  it('names kinds the way the statements do', () => {
    expect(KIND_LABELS).toEqual({ new_hire: 'New hire', refresh: 'Focal', special: 'Special' })
    // Focal first: it is the kind nearly every review carries.
    expect(KINDS).toEqual(['refresh', 'special', 'new_hire'])
  })

  it('names the review cycles, and badges only the unusual ones', () => {
    expect(CYCLE_LABELS).toEqual({
      standard: 'Standard focal',
      accelerated: 'Accelerated focal',
      off_cycle: 'Off-cycle',
    })
    expect(CYCLES).toEqual(['standard', 'accelerated', 'off_cycle'])
    expect(cycleBadge('standard')).toBeNull()
    expect(cycleBadge('accelerated')).toBe('Accelerated')
    expect(cycleBadge('off_cycle')).toBe('Off-cycle')
  })

  it('names a grant in a sentence once — a label already ending in "grant" gets no second one', () => {
    expect(grantName('FY29 new hire')).toBe('FY29 new hire grant')
    // The seed chips suggest "<review> grant" (spec §3), so a seeded grant's label ends in it.
    expect(grantName('FY32 Focal grant')).toBe('FY32 Focal grant')
    expect(grantName('Retention Grant')).toBe('Retention Grant')
    // Only the WORD: a label that merely ends in those letters is still given the noun.
    expect(grantName('Immigrant')).toBe('Immigrant grant')
  })
})

describe('sortReviews', () => {
  it('orders by effective date, an undated review as January 1 of its focal year, same-day ties by id', () => {
    const dec = compReview({ id: 1, focal_year: 2030, base_effective_date: '2030-12-01' })
    const marLate = compReview({ id: 5, focal_year: 2030, base_effective_date: '2030-03-01' })
    const marEarly = compReview({ id: 2, focal_year: 2030, base_effective_date: '2030-03-01' })
    const undated = compReview({ id: 9, focal_year: 2030 })
    const before = compReview({ id: 3, focal_year: 2029, base_effective_date: '2029-12-31' })
    const feed = [dec, marLate, undated, before, marEarly]
    expect(sortReviews(feed).map((r) => r.id)).toEqual([3, 9, 2, 5, 1])
    // A copy: the feed itself is never reordered under its owner.
    expect(feed.map((r) => r.id)).toEqual([1, 5, 9, 3, 2])
  })
})

describe('check sentences — never colour-only', () => {
  const rsu = (over: Partial<RsuCheckOut>): RsuCheckOut => ({
    grant_id: 1,
    label: 'G',
    expected_shares: 406,
    shares: 406,
    status: 'match',
    ...over,
  })

  it('says matches / differs by in words for a grant’s RSU count', () => {
    expect(rsuCheckText(rsu({}))).toBe('406 RSUs — matches')
    expect(rsuCheckText(rsu({ shares: 400, status: 'differs' }))).toBe(
      'Statement math says 406 RSUs; this grant holds 400 — differs by 6',
    )
    // Over or under, the gap is a size.
    expect(rsuCheckText(rsu({ shares: 410, status: 'differs' }))).toBe(
      'Statement math says 406 RSUs; this grant holds 410 — differs by 4',
    )
    expect(rsuCheckText(rsu({ expected_shares: 12000, shares: 12000 }))).toBe('12,000 RSUs — matches')
  })

  it('says the annual pay matches, or what the statement says and by how much it differs', () => {
    expect(annualPayText('130000.00', 'match')).toBe('$130,000 — matches the statement')
    expect(annualPayText('130000.00', 'differs', '131000.00')).toBe(
      '$130,000 — the statement says $131,000 (differs by $1,000)',
    )
    // Nothing stated: the figure alone, no claim either way.
    expect(annualPayText('130000.00', null)).toBe('$130,000')
  })

  const unvested = (over: Partial<UnvestedCheckOut>): UnvestedCheckOut => ({
    as_of: '2030-12-20',
    stated_shares: 455,
    dashboard_shares: 455,
    difference: 0,
    status: 'match',
    by_grant: [],
    undated_grants: [],
    ...over,
  })

  it('summarises the unvested check', () => {
    expect(unvestedCheckText(unvested({}))).toBe('455 sh unvested on Dec 20, 2030 — matches')
    expect(unvestedCheckText(unvested({ dashboard_shares: 460, difference: 5, status: 'differs' }))).toBe(
      'Dashboard 460 sh vs statement 455 sh on Dec 20, 2030 — differs by 5',
    )
    expect(unvestedCheckText(unvested({ dashboard_shares: 450, difference: -5, status: 'differs' }))).toBe(
      'Dashboard 450 sh vs statement 455 sh on Dec 20, 2030 — differs by 5',
    )
  })

  it('speaks a pre-split statement’s units: today’s counts divided by the split, its own figure as written', () => {
    // Split 10: the statement said 121 unvested; the server compared 1,210 against the dashboard's
    // 1,220. Every count a pre-split statement is checked against is a multiple of the split.
    const off = unvested({ stated_shares: 1210, dashboard_shares: 1220, difference: 10, status: 'differs' })
    expect(unvestedCheckText(off, 10, '121')).toBe('Dashboard 122 sh vs statement 121 sh on Dec 20, 2030 — differs by 1')
    // Under or over, the gap is a size in statement shares.
    expect(unvestedCheckText({ ...off, dashboard_shares: 1200, difference: -10 }, 10, '121')).toBe(
      'Dashboard 120 sh vs statement 121 sh on Dec 20, 2030 — differs by 1',
    )
    // A saved review's stored 4dp figure reads as the statement printed it.
    expect(unvestedCheckText(unvested({ stated_shares: 1210, dashboard_shares: 1210 }), 10, '121.0000')).toBe(
      '121 sh unvested on Dec 20, 2030 — matches',
    )
    // Without the figure itself, the stated count divided back.
    expect(unvestedCheckText(off, 10)).toBe('Dashboard 122 sh vs statement 121 sh on Dec 20, 2030 — differs by 1')
    expect(unvestedPartText({ grant_id: 3, label: 'FY24 Focal Grant', unvested_shares: 400 }, 10)).toBe('FY24 Focal Grant: 40 sh unvested')
    expect(unvestedPartText({ grant_id: 3, label: 'FY24 Focal Grant', unvested_shares: 400 })).toBe('FY24 Focal Grant: 400 sh unvested')
    // A grant's RSU check: 4,060 expected and 4,000 held today are the statement's 406 and 400.
    expect(rsuCheckText(statementRsuCheck({ expected_shares: 4060, shares: 4000, status: 'differs' }, 10))).toBe(
      'Statement math says 406 RSUs; this grant holds 400 — differs by 6',
    )
    expect(preSplitNote(10)).toBe('Pre-split statement — its counts are quoted as printed: 1 statement share = 10 shares today.')
  })

  it('says a saved pre-split grant’s count both ways, the statement’s and today’s', () => {
    // The detail's grant line above the check prints today's "4,000 sh"; the check quotes the
    // statement's 400 and says which 4,000 it is.
    expect(savedRsuCheckText({ expected_shares: 4060, shares: 4000, status: 'differs' }, 10)).toBe(
      'Statement math says 406 RSUs; this grant holds 400 (4,000 today) — differs by 6',
    )
    expect(savedRsuCheckText({ expected_shares: 4060, shares: 4060, status: 'match' }, 10)).toBe('406 RSUs (4,060 today) — matches')
    // A statement in today's units has nothing to translate.
    expect(savedRsuCheckText({ expected_shares: 406, shares: 400, status: 'differs' }, 1)).toBe(
      'Statement math says 406 RSUs; this grant holds 400 — differs by 6',
    )
  })

  it('names the grants an incomplete check is waiting on', () => {
    const incomplete = (undated: string[]) =>
      unvestedCheckText(unvested({ dashboard_shares: 0, difference: -455, status: 'incomplete', undated_grants: undated }))
    expect(incomplete(['A'])).toBe('Add a grant date to A to check this')
    expect(incomplete(['A', 'B'])).toBe('Add grant dates to A and B to check this')
    expect(incomplete(['A', 'B', 'C'])).toBe('Add grant dates to A, B and C to check this')
  })

  it('sends a grant the engine cannot schedule to the grants card, not to a grant date', () => {
    const incomplete = (left: string[]) =>
      unvestedCheckText(unvested({ dashboard_shares: 0, difference: -455, status: 'incomplete', undated_grants: left }))
    // The server's own suffix names it; a date would not make its vesting schedulable.
    expect(incomplete(['FY29 Grant (cannot be scheduled)'])).toBe("Fix FY29 Grant's vesting on the grants card")
    expect(incomplete(['FY29 Grant (cannot be scheduled)', 'FY30 Grant (cannot be scheduled)'])).toBe(
      'Fix the vesting of FY29 Grant and FY30 Grant on the grants card',
    )
    // Both reasons at once: each grant gets its own remedy.
    expect(incomplete(['FY31 Focal', 'FY29 Grant (cannot be scheduled)'])).toBe(
      "Add a grant date to FY31 Focal to check this; fix FY29 Grant's vesting on the grants card",
    )
  })
})

describe('reviewCheckSummary — one table cell for every check of a review', () => {
  const matchingRsu: RsuCheckOut = { grant_id: 1, label: 'FY31 Focal', expected_shares: 406, shares: 406, status: 'match' }
  const matchingUnvested: UnvestedCheckOut = {
    as_of: '2030-03-01',
    stated_shares: 900,
    dashboard_shares: 900,
    difference: 0,
    status: 'match',
    by_grant: [],
    undated_grants: [],
  }
  const matching = compReview({
    id: 1,
    annual_pay: '130000.00',
    stated_annual_pay: '130000.00',
    annual_pay_status: 'match',
    rsu_checks: [matchingRsu],
    unvested_check: matchingUnvested,
  })

  it('says Matches only when every stated check matches', () => {
    expect(reviewCheckSummary(matching)).toEqual({ tone: 'ok', text: '✓ Matches' })
    // One check is enough to vouch for: a review stating only its annual pay.
    expect(
      reviewCheckSummary(compReview({ id: 2, annual_pay: '1.00', stated_annual_pay: '1.00', annual_pay_status: 'match' })),
    ).toEqual({ tone: 'ok', text: '✓ Matches' })
  })

  it('names the first difference in the statement’s reading order: grants, annual pay, unvested', () => {
    const rsuOff = { ...matchingRsu, shares: 400, status: 'differs' as const }
    const payOff = {
      annual_pay: '130000.00',
      stated_annual_pay: '131000.00',
      annual_pay_status: 'differs' as const,
    }
    const unvestedOff = { ...matchingUnvested, dashboard_shares: 905, difference: 5, status: 'differs' as const }

    expect(reviewCheckSummary({ ...matching, rsu_checks: [matchingRsu, rsuOff] })).toEqual({
      tone: 'warn',
      text: '△ RSU count differs by 6 — see grants',
    })
    expect(reviewCheckSummary({ ...matching, ...payOff })).toEqual({
      tone: 'warn',
      text: '△ Annual pay differs by $1,000',
    })
    expect(reviewCheckSummary({ ...matching, unvested_check: unvestedOff })).toEqual({
      tone: 'warn',
      text: '△ Unvested differs by 5 sh — see grants',
    })
    // Two at once: the grant comes first, as it does on the statement.
    expect(reviewCheckSummary({ ...matching, ...payOff, rsu_checks: [rsuOff], unvested_check: unvestedOff })).toEqual({
      tone: 'warn',
      text: '△ RSU count differs by 6 — see grants',
    })
  })

  it('asks for grant dates when the unvested check is incomplete, unless something already differs', () => {
    const incomplete = { ...matchingUnvested, status: 'incomplete' as const, undated_grants: ['FY31 Focal'] }
    expect(reviewCheckSummary({ ...matching, unvested_check: incomplete })).toEqual({
      tone: 'incomplete',
      text: 'Add grant dates',
    })
    // A grant the engine cannot schedule needs its vesting fixed, not a date.
    const stuck = { ...incomplete, undated_grants: ['FY29 Grant (cannot be scheduled)'] }
    expect(reviewCheckSummary({ ...matching, unvested_check: stuck })).toEqual({
      tone: 'incomplete',
      text: 'Fix grant vesting',
    })
    const both = { ...incomplete, undated_grants: ['FY31 Focal', 'FY29 Grant (cannot be scheduled)'] }
    expect(reviewCheckSummary({ ...matching, unvested_check: both })).toEqual({
      tone: 'incomplete',
      text: 'Add grant dates, fix vesting',
    })
    expect(
      reviewCheckSummary({
        ...matching,
        unvested_check: incomplete,
        stated_annual_pay: '131000.00',
        annual_pay_status: 'differs',
      }),
    ).toEqual({ tone: 'warn', text: '△ Annual pay differs by $1,000' })
  })

  it('sizes a pre-split statement’s gap in its own units, as the detail it points to does', () => {
    // Split 10 (invented): 4,060 expected and 4,000 held today are the statement's 406 and 400;
    // 1,220 counted against a stated 1,210 is its 122 against 121. The stated column beside the
    // cell counts today's shares, so the cell says whose units it is in.
    const preSplit = { ...matching, split_factor: 10 }
    const rsuOff = { ...matchingRsu, expected_shares: 4060, shares: 4000, status: 'differs' as const }
    expect(reviewCheckSummary({ ...preSplit, rsu_checks: [rsuOff] })).toEqual({
      tone: 'warn',
      text: '△ Pre-split RSU count differs by 6 — see grants',
    })
    const unvestedOff = { ...matchingUnvested, stated_shares: 1210, dashboard_shares: 1220, difference: 10, status: 'differs' as const }
    expect(reviewCheckSummary({ ...preSplit, unvested_check: unvestedOff })).toEqual({
      tone: 'warn',
      text: '△ Pre-split unvested differs by 1 sh — see grants',
    })
  })

  it('claims nothing for a review that states nothing to check', () => {
    expect(reviewCheckSummary(compReview({ id: 3 }))).toEqual({ tone: 'none', text: '—' })
  })
})

describe('the statement form’s live check sentences', () => {
  // A pre-split statement: 4 statement RSUs at a $900 conversion price are 40 shares today at
  // $90, vesting in tens. ceil(3500 / 900) = 4.
  const PREVIEWED: ReviewGrantPreviewOut = {
    label: 'FY26 Grant',
    kind: 'refresh',
    shares: 40,
    grant_price: '90.0000',
    vest_quantum: 10,
    first_vest_date: '2024-09-18',
    suggested_first_vest_date: '2024-09-18',
    expected_shares: 40,
    shares_status: 'match',
    vest_count: 16,
    vests: [],
  }

  it('answers in the statement’s own units, the ones just typed', () => {
    expect(previewGrantText(PREVIEWED, 10)).toBe('FY26 Grant: 4 RSUs — matches')
    expect(previewGrantText({ ...PREVIEWED, shares: 50, shares_status: 'differs' }, 10)).toBe(
      'FY26 Grant: Statement math says 4 RSUs; this grant holds 5 — differs by 1',
    )
  })

  it('makes no claim for a grant without a target value', () => {
    expect(previewGrantText({ ...PREVIEWED, expected_shares: null, shares_status: null }, 10)).toBe('FY26 Grant: 4 RSUs')
  })

  it('says where the grant starts vesting and for how many dates', () => {
    expect(previewVestText(PREVIEWED)).toBe('First vest Sep 18, 2024 · 16 vests')
    expect(previewVestText({ ...PREVIEWED, vest_count: 1 })).toBe('First vest Sep 18, 2024 · 1 vest')
  })

  it('names what the checks wait for, in the form’s order', () => {
    expect(checksWaitText(['review name', 'current base', 'effective date'])).toBe(
      'Checks start when the review name, current base and effective date are filled.',
    )
    expect(checksWaitText(['conversion price'])).toBe('Checks start when the conversion price is filled.')
  })
})
