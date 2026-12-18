import { beforeEach, describe, expect, it } from 'vitest'
import type { MonthProposal, ProposalRow } from '../../api/monthProposal'
import { setServerToday } from '../../utils/productToday'
import {
  differsSentence,
  prefillFrom,
  readingsToUse,
  recordedSentence,
  sameCents,
  sourceMark,
  summarySentence,
  untouchedFills,
  usableProposal,
} from './sources'

// The server's year decides when a day carries its year (utils/asOf.ts); setup forgets the day.
beforeEach(() => setServerToday('2027-01-05'))

const row = (over: Partial<ProposalRow> & Pick<ProposalRow, 'account_id' | 'source'>): ProposalRow => ({
  value: '100.00', reading_date: null, label: null, note: null, stored: null, ...over,
})

const proposal = (rows: ProposalRow[], over: Partial<MonthProposal> = {}): MonthProposal => ({
  month: '2027-01-01',
  active: true,
  recorded_automatically: false,
  window_end: '2027-01-10',
  rows,
  summary: { synced: 0, estimated: 0, rule: 0, carried: 0, none: 0, differs: 0 },
  ...over,
})

describe('usableProposal (account connections spec §12: inactive changes nothing)', () => {
  it('keeps an active proposal', () => {
    const p = proposal([row({ account_id: 1, source: 'synced' })])
    expect(usableProposal(p)).toBe(p)
  })

  it('drops an inactive one, and anything that is not the §10.4 shape', () => {
    expect(usableProposal(proposal([], { active: false }))).toBeNull()
    expect(usableProposal(null)).toBeNull()
    expect(usableProposal({})).toBeNull()
    expect(usableProposal({ active: true, rows: 'x', summary: {} })).toBeNull()
    expect(usableProposal({ active: true, rows: [] })).toBeNull()
  })
})

describe('sameCents', () => {
  it('compares amounts as cents, not as strings', () => {
    expect(sameCents('1500.25', '1500.25')).toBe(true)
    expect(sameCents('1500.250', '1500.25')).toBe(true)
    expect(sameCents('$1,500.25', '1500.25')).toBe(true)
    expect(sameCents('=1500+0.25', '1500.25')).toBe(true)
    expect(sameCents('1500', '1500.00')).toBe(true)
    expect(sameCents('-0.00', '0.00')).toBe(true)
    expect(sameCents('1500.26', '1500.25')).toBe(false)
    expect(sameCents('-1500.25', '1500.25')).toBe(false)
  })

  it('never matches a blank or text that is not an amount', () => {
    expect(sameCents('', '0.00')).toBe(false)
    expect(sameCents('abc', '0.00')).toBe(false)
    expect(sameCents('1.00', null)).toBe(false)
  })
})

describe('prefillFrom (spec §12.1)', () => {
  it('takes synced, estimated and rule values for the rows it is given, and nothing else', () => {
    const p = proposal([
      row({ account_id: 1, source: 'synced', value: '1500.25' }),
      row({ account_id: 2, source: 'estimated', value: '81234.10' }),
      row({ account_id: 3, source: 'rule', value: '17950.00' }),
      row({ account_id: 4, source: 'carried', value: '50.00' }),
      row({ account_id: 5, source: 'none', value: null }),
      row({ account_id: 6, source: 'synced', value: '9.00' }),
    ])
    expect(prefillFrom(p, [1, 2, 3, 4, 5])).toEqual({ 1: '1500.25', 2: '81234.10', 3: '17950.00' })
  })
})

describe('untouchedFills', () => {
  it('fills only the boxes still holding their seed', () => {
    const seed = { 1: '10.00', 2: '20.00', 3: '30.00' }
    const current = { 1: '10.00', 2: '25', 3: '30.00' }
    expect(untouchedFills(current, seed, { 1: '11.00', 2: '22.00' })).toEqual({ 1: '11.00' })
  })
})

describe('sourceMark (spec §12.2)', () => {
  const synced = row({ account_id: 1, source: 'synced', value: '1500.25', reading_date: '2027-01-01', label: 'Example Bank' })

  it('marks a synced row with its reading day, and says where from', () => {
    expect(sourceMark(synced, '1500.25')).toEqual({
      kind: 'mark', text: 'Read Jan 1', description: 'Read from Example Bank on Jan 1',
    })
  })

  it('marks an estimate and a rule', () => {
    expect(sourceMark(row({
      account_id: 2, source: 'estimated', value: '81234.10', reading_date: '2027-01-01', label: 'Example Plan',
    }), '81234.10')).toEqual({
      kind: 'mark', text: 'Estimated', description: 'Estimated from the Example Plan total read Jan 1',
    })
    expect(sourceMark(row({
      account_id: 3, source: 'rule', value: '17950.00', label: 'Changes by -50.00 each month',
    }), '17950')).toEqual({ kind: 'mark', text: 'By rule', description: 'Changes by -50.00 each month' })
  })

  it('takes the mark away while the box holds another amount, and gives it back for the same one', () => {
    expect(sourceMark(synced, '1500.26')).toBeNull()
    expect(sourceMark(synced, '')).toBeNull()
    expect(sourceMark(synced, '$1,500.25')?.kind).toBe('mark')
  })

  it('shows a note in the mark’s place when there is no mark', () => {
    const carried = row({ account_id: 4, source: 'carried', value: '0.00', note: 'No reading yet from Example Brokerage' })
    expect(sourceMark(carried, '0.00')).toEqual({ kind: 'note', text: 'No reading yet from Example Brokerage' })
    expect(sourceMark({ ...synced, note: 'A note' }, '1.00')).toEqual({ kind: 'note', text: 'A note' })
  })

  it('says a read row’s note beside its mark, since it is about the figure in the box', () => {
    const short = { ...synced, note: 'Example Brokerage holds fewer shares than your unsold ESPP lots' }
    expect(sourceMark(short, '1500.25')).toEqual({
      kind: 'mark', text: 'Read Jan 1', description: 'Read from Example Bank on Jan 1',
      note: 'Example Brokerage holds fewer shares than your unsold ESPP lots',
    })
    // An empty note is no note, and an estimate or a rule keeps its mark alone.
    expect(sourceMark({ ...synced, note: '' }, '1500.25')).toEqual({
      kind: 'mark', text: 'Read Jan 1', description: 'Read from Example Bank on Jan 1',
    })
    expect(sourceMark(row({
      account_id: 3, source: 'rule', value: '17950.00', label: 'Changes by -50.00 each month', note: 'A note',
    }), '17950')).toEqual({ kind: 'mark', text: 'By rule', description: 'Changes by -50.00 each month' })
  })

  it('marks nothing on a carried row without a note, or on no row', () => {
    expect(sourceMark(row({ account_id: 4, source: 'carried', value: '0.00' }), '0.00')).toBeNull()
    expect(sourceMark(undefined, '0.00')).toBeNull()
  })
})

describe('summarySentence (spec §12.3)', () => {
  it('counts each source, carried from the 1st before', () => {
    expect(summarySentence({ synced: 29, estimated: 7, rule: 2, carried: 3, none: 0, differs: 0 }, '2027-01-01'))
      .toBe('29 read from your accounts, 7 estimated, 2 by rule, 3 carried from Dec 1, 2026.')
  })

  it('leaves out a source with nothing in it, and says nothing when every count is zero', () => {
    expect(summarySentence({ synced: 1, estimated: 0, rule: 0, carried: 2, none: 1, differs: 0 }, '2027-02-01'))
      .toBe('1 read from your accounts, 2 carried from Jan 1.')
    expect(summarySentence({ synced: 0, estimated: 0, rule: 0, carried: 0, none: 4, differs: 0 }, '2027-02-01')).toBeNull()
  })
})

describe('readingsToUse (spec §12.3)', () => {
  const p = proposal([
    row({ account_id: 1, source: 'synced', value: '1500.25', stored: '1400.00' }),
    row({ account_id: 2, source: 'estimated', value: '200.00', stored: '200.00' }),
    row({ account_id: 3, source: 'rule', value: '300.00', stored: '310.00' }),
    row({ account_id: 4, source: 'carried', value: '40.00', stored: '41.00' }),
    row({ account_id: 5, source: 'synced', value: '500.00', stored: null }),
    row({ account_id: 6, source: 'synced', value: '600.00', stored: '1.00' }),
    row({ account_id: 7, source: 'synced', value: '700.00', stored: '1.00' }),
  ])

  it('fills the editable rows whose stored figure differs from a reading or an estimate', () => {
    const boxes = { 1: '1400.00', 2: '200.00', 3: '310.00', 4: '41.00', 5: '5.00', 6: '1.00', 7: '700' }
    expect(readingsToUse(p, boxes, new Set([1, 2, 3, 4, 5, 7]))).toEqual({ 1: '1500.25' })
  })

  it('never offers a rule: a rule seeds an empty month, and a stored figure outranks it', () => {
    const ruleOnly = proposal([row({ account_id: 3, source: 'rule', value: '300.00', stored: '310.00' })])
    expect(readingsToUse(ruleOnly, { 3: '310.00' }, new Set([3]))).toEqual({})
  })

  it('offers an estimate as it does a reading', () => {
    const estimated = proposal([row({ account_id: 2, source: 'estimated', value: '200.00', stored: '180.00' })])
    expect(readingsToUse(estimated, { 2: '180.00' }, new Set([2]))).toEqual({ 2: '200.00' })
  })

  it('has nothing left once the boxes hold the readings', () => {
    expect(readingsToUse(p, { 1: '1500.25' }, new Set([1, 3]))).toEqual({})
  })
})

describe('the step’s sentences (spec §12.3)', () => {
  it('counts the accounts with a newer reading', () => {
    expect(differsSentence(5)).toBe('5 accounts have a newer reading than what is entered.')
    expect(differsSentence(1)).toBe('1 account has a newer reading than what is entered.')
  })

  it('says once that the job recorded the month, and names the action that marks it reviewed', () => {
    expect(recordedSentence('2027-01-02', '2027-01-01')).toBe(
      'Recorded automatically on Jan 2. It counts as reviewed only once you choose Save and close January on the Review step.',
    )
  })
})
