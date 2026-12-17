import { beforeEach, describe, expect, it } from 'vitest'
import type { SpendingProposal, SpendingProposalLine } from '../../api/spendingProposal'
import { setServerToday } from '../../utils/productToday'
import {
  boxesMatch,
  categoryMark,
  categoriesDifferSentence,
  feedSentence,
  followProposal,
  landProposal,
  proposalBoxes,
  recordedSpendingSentence,
  retiredLines,
  retiredSentence,
  uniqueSentences,
  unsavedSeedSentence,
  seedFills,
  spendingCase,
  takeHomeMark,
  takeHomeSeed,
  transactionsToUse,
  unassignedSentence,
  unplacedSentence,
  usableSpendingProposal,
  type FlowsBoxes,
} from './spendingSources'

// The server's year decides when a day or month carries its year (utils/asOf.ts).
beforeEach(() => setServerToday('2026-12-17'))

const line = (category_id: number, value: string, count = 1, stored: string | null = null): SpendingProposalLine => ({
  category_id, value, count, stored,
})

const proposal = (over: Partial<SpendingProposal> = {}): SpendingProposal => ({
  month: '2026-11-01',
  active: true,
  recorded_automatically: false,
  recorded_on: null,
  ready_on: '2026-12-05',
  lines: [line(4, '612.40', 31), line(5, '88.10', 3)],
  take_home: {
    value: '8400.00', count: 4,
    by_person: [{ person_id: 1, value: '5200.00' }, { person_id: 2, value: '3200.00' }],
    unassigned_value: '0.00', unassigned_count: 0, stored: null, stored_by_person: [],
  },
  summary: { transactions: 143, accounts: 6, unplaced: 4, unplaced_value: '210.55', not_counted: 21, differs: 0 },
  waiting: [],
  ...over,
})

const takeHome = (over: Partial<SpendingProposal['take_home']>): SpendingProposal['take_home'] => ({
  ...proposal().take_home, ...over,
})

const blank = (ids: number[]): FlowsBoxes => ({
  amounts: Object.fromEntries(ids.map((id) => [id, '0.00'])), netPay: '', netPayByPerson: undefined,
})

describe('usableSpendingProposal (spec §11: a failed or inactive proposal changes nothing)', () => {
  it('keeps an active proposal', () => {
    const p = proposal()
    expect(usableSpendingProposal(p)).toBe(p)
  })

  it('drops an inactive one and anything that is not the §9.5 shape', () => {
    expect(usableSpendingProposal(proposal({ active: false }))).toBeNull()
    expect(usableSpendingProposal(null)).toBeNull()
    expect(usableSpendingProposal(undefined)).toBeNull()
    expect(usableSpendingProposal('<html>')).toBeNull()
    expect(usableSpendingProposal({})).toBeNull()
    expect(usableSpendingProposal({ ...proposal(), lines: 'x' })).toBeNull()
    expect(usableSpendingProposal({ ...proposal(), take_home: null })).toBeNull()
    expect(usableSpendingProposal({ ...proposal(), summary: null })).toBeNull()
    expect(usableSpendingProposal({ ...proposal(), waiting: undefined })).toBeNull()
    expect(usableSpendingProposal({ ...proposal(), take_home: { ...proposal().take_home, by_person: null } })).toBeNull()
  })

  it('drops an active answer missing a part the step reads, rather than failing as it draws', () => {
    const { value: _value, ...noValue } = proposal().take_home
    void _value
    expect(usableSpendingProposal({ ...proposal(), take_home: noValue })).toBeNull()
    expect(usableSpendingProposal({ ...proposal(), take_home: { ...proposal().take_home, count: '4' } })).toBeNull()
    expect(usableSpendingProposal({ ...proposal(), take_home: { ...proposal().take_home, unassigned_count: undefined } })).toBeNull()
    expect(usableSpendingProposal({ ...proposal(), take_home: { ...proposal().take_home, by_person: [{ person_id: 1 }] } })).toBeNull()
    expect(usableSpendingProposal({ ...proposal(), lines: [{ category_id: 4, value: 612.4, count: 31, stored: null }] })).toBeNull()
    expect(usableSpendingProposal({ ...proposal(), lines: [{ category_id: 4, value: '612.40' }] })).toBeNull()
    expect(usableSpendingProposal({ ...proposal(), summary: { ...proposal().summary, transactions: undefined } })).toBeNull()
    expect(usableSpendingProposal({ ...proposal(), summary: { ...proposal().summary, differs: '0' } })).toBeNull()
    expect(usableSpendingProposal({ ...proposal(), waiting: [1] })).toBeNull()
    expect(usableSpendingProposal({ ...proposal(), recorded_automatically: 'yes' })).toBeNull()
  })
})

describe('spendingCase (spec §11.1)', () => {
  it('is empty for a month with no stored spending and no take-home', () => {
    expect(spendingCase(proposal(), false)).toBe('empty')
    // Even with the job's flag, a month whose rows are gone has nothing stored to keep.
    expect(spendingCase(proposal({ recorded_automatically: true }), false)).toBe('empty')
  })

  it('is recorded for a month the job wrote and nobody has saved since', () => {
    expect(spendingCase(proposal({ recorded_automatically: true }), true)).toBe('recorded')
  })

  it('is typed for any other month', () => {
    expect(spendingCase(proposal(), true)).toBe('typed')
  })
})

describe('takeHomeSeed (spec §11.1)', () => {
  it('gives a household of one or none the household figure', () => {
    expect(takeHomeSeed(proposal(), [1])).toEqual({ netPay: '8400.00', netPayByPerson: undefined })
    expect(takeHomeSeed(proposal(), [])).toEqual({ netPay: '8400.00', netPayByPerson: undefined })
    // Unassigned deposits do not matter when there is no one to give them to.
    expect(takeHomeSeed(proposal({ take_home: takeHome({ unassigned_count: 2, unassigned_value: '400.00' }) }), [1]))
      .toEqual({ netPay: '8400.00', netPayByPerson: undefined })
  })

  it('gives two or more people their own figures when every deposit has a person', () => {
    expect(takeHomeSeed(proposal(), [1, 2])).toEqual({
      netPay: '8400.00', netPayByPerson: { 1: '5200.00', 2: '3200.00' },
    })
  })

  it('leaves blank a person no deposit names: the transactions do not know their pay', () => {
    const p = proposal({ take_home: takeHome({ value: '5200.00', by_person: [{ person_id: 1, value: '5200.00' }] }) })
    expect(takeHomeSeed(p, [1, 2])).toEqual({ netPay: '5200.00', netPayByPerson: { 1: '5200.00', 2: '' } })
  })

  it('fills nothing while a deposit has no person in a household of two', () => {
    expect(takeHomeSeed(proposal({ take_home: takeHome({ unassigned_count: 1, unassigned_value: '400.00' }) }), [1, 2])).toBeNull()
  })

  it('fills nothing with no pay deposit, a negative total or a negative person', () => {
    expect(takeHomeSeed(proposal({ take_home: takeHome({ count: 0, value: '0.00', by_person: [] }) }), [1])).toBeNull()
    expect(takeHomeSeed(proposal({ take_home: takeHome({ value: '-50.00' }) }), [1])).toBeNull()
    expect(takeHomeSeed(proposal({
      take_home: takeHome({ by_person: [{ person_id: 1, value: '8450.00' }, { person_id: 2, value: '-50.00' }] }),
    }), [1, 2])).toBeNull()
    expect(takeHomeSeed(proposal({ take_home: takeHome({ by_person: [] }) }), [1, 2])).toBeNull()
  })

  it('takes a zero total as a figure', () => {
    expect(takeHomeSeed(proposal({ take_home: takeHome({ value: '0.00', count: 2 }) }), [1])).toEqual({
      netPay: '0.00', netPayByPerson: undefined,
    })
  })
})

describe('proposalBoxes (spec §11.1)', () => {
  it('puts each line in its box and 0.00 in the rest, and the take-home by the rule', () => {
    expect(proposalBoxes(proposal(), [4, 5, 6], [1], blank([4, 5, 6]))).toEqual({
      amounts: { 4: '612.40', 5: '88.10', 6: '0.00' }, netPay: '8400.00', netPayByPerson: undefined,
    })
  })

  it('sets a category the job wrote that has no line any more to 0.00', () => {
    const stored: FlowsBoxes = { amounts: { 4: '600.00', 5: '90.00', 6: '45.00' }, netPay: '8000.00', netPayByPerson: undefined }
    expect(proposalBoxes(proposal(), [4, 5, 6], [1], stored).amounts).toEqual({ 4: '612.40', 5: '88.10', 6: '0.00' })
  })

  it('keeps the stored take-home where the proposal cannot fill it', () => {
    const stored: FlowsBoxes = { amounts: { 4: '600.00' }, netPay: '8000.00', netPayByPerson: { 1: '5000.00', 2: '3000.00' } }
    const p = proposal({ take_home: takeHome({ unassigned_count: 1, unassigned_value: '400.00' }) })
    const boxes = proposalBoxes(p, [4], [1, 2], stored)
    expect(boxes.netPay).toBe('8000.00')
    expect(boxes.netPayByPerson).toEqual({ 1: '5000.00', 2: '3000.00' })
  })

  it('keeps the stored figure of a person no deposit names, and totals the boxes', () => {
    // The job names every member, with 0.00 for one with no pay; the proposal names only the paid.
    const stored: FlowsBoxes = { amounts: { 4: '612.40' }, netPay: '5200.00', netPayByPerson: { 1: '5200.00', 2: '0.00' } }
    const p = proposal({ take_home: takeHome({ value: '5300.00', by_person: [{ person_id: 1, value: '5300.00' }] }) })
    expect(proposalBoxes(p, [4], [1, 2], stored)).toMatchObject({ netPay: '5300.00', netPayByPerson: { 1: '5300.00', 2: '0.00' } })
    // A stored figure for that person is part of the household total.
    const paid: FlowsBoxes = { ...stored, netPayByPerson: { 1: '5200.00', 2: '300.00' } }
    expect(proposalBoxes(p, [4], [1, 2], paid)).toMatchObject({ netPay: '5600.00', netPayByPerson: { 1: '5300.00', 2: '300.00' } })
    // With nothing stored the box stays blank.
    expect(proposalBoxes(p, [4], [1, 2], blank([4]))).toMatchObject({ netPay: '5300.00', netPayByPerson: { 1: '5300.00', 2: '' } })
  })

  it('leaves out a line whose category is not on screen', () => {
    expect(proposalBoxes(proposal({ lines: [line(99, '10.00')] }), [4], [1], blank([4])).amounts).toEqual({ 4: '0.00' })
  })

  it('keeps a negative line (refunds outweighing purchases)', () => {
    expect(proposalBoxes(proposal({ lines: [line(4, '-12.00', 2)] }), [4], [1], blank([4])).amounts).toEqual({ 4: '-12.00' })
  })
})

describe('seedFills', () => {
  it('says whether a seed puts anything a save would write in a box', () => {
    expect(seedFills(proposalBoxes(proposal(), [4], [1], blank([4])))).toBe(true)
    expect(seedFills({ amounts: { 4: '0.00' }, netPay: '', netPayByPerson: undefined })).toBe(false)
    expect(seedFills({ amounts: { 4: '0.00' }, netPay: '0.00', netPayByPerson: undefined })).toBe(true)
    expect(seedFills({ amounts: { 4: '-3.00' }, netPay: '', netPayByPerson: undefined })).toBe(true)
  })
})

describe('followProposal (spec §11.1: a box the reader typed keeps the figure)', () => {
  it('moves only the boxes still holding what was last put there', () => {
    const shown: FlowsBoxes = { amounts: { 4: '612.40', 5: '88.10' }, netPay: '8400.00', netPayByPerson: undefined }
    const current: FlowsBoxes = { amounts: { 4: '650', 5: '88.10' }, netPay: '8400.00', netPayByPerson: undefined }
    const target: FlowsBoxes = { amounts: { 4: '700.00', 5: '95.00' }, netPay: '9000.00', netPayByPerson: undefined }
    expect(followProposal(current, shown, target)).toEqual({
      amounts: { 4: '650', 5: '95.00' }, netPay: '9000.00', netPayByPerson: undefined,
    })
  })

  it('moves the take-home as one, and not at all once any of its boxes was typed', () => {
    const shown: FlowsBoxes = { amounts: {}, netPay: '8400.00', netPayByPerson: { 1: '5200.00', 2: '3200.00' } }
    const current: FlowsBoxes = { amounts: {}, netPay: '8500.00', netPayByPerson: { 1: '5300.00', 2: '3200.00' } }
    const target: FlowsBoxes = { amounts: {}, netPay: '9000.00', netPayByPerson: { 1: '5800.00', 2: '3200.00' } }
    expect(followProposal(current, shown, target)).toEqual(current)
    expect(followProposal(shown, shown, target)).toEqual(target)
  })

  it('leaves alone a box it never filled (a category added since the seed)', () => {
    const shown: FlowsBoxes = { amounts: {}, netPay: '', netPayByPerson: undefined }
    const current: FlowsBoxes = { amounts: { 4: '0.00' }, netPay: '', netPayByPerson: undefined }
    expect(followProposal(current, shown, { amounts: { 4: '1.00' }, netPay: '', netPayByPerson: undefined }).amounts)
      .toEqual({ 4: '0.00' })
  })
})

describe('categoryMark (spec §11.2)', () => {
  it('counts the transactions while the box holds the line’s value, to the cent', () => {
    expect(categoryMark(line(4, '612.40', 31), '612.40', '2026-11-01', 'Groceries')).toEqual({
      text: '31 transactions', label: 'November Groceries: 31 transactions, show them',
    })
    expect(categoryMark(line(4, '612.40', 31), '$612.4', '2026-11-01', 'Groceries')).not.toBeNull()
    expect(categoryMark(line(4, '612.40', 1), '612.40', '2026-11-01', 'Groceries')).toEqual({
      text: '1 transaction', label: 'November Groceries: 1 transaction, show them',
    })
  })

  it('goes once the box says something else, and never comes without a line', () => {
    expect(categoryMark(line(4, '612.40', 31), '612.41', '2026-11-01', 'Groceries')).toBeNull()
    expect(categoryMark(line(4, '612.40', 31), '', '2026-11-01', 'Groceries')).toBeNull()
    expect(categoryMark(undefined, '0.00', '2026-11-01', 'Groceries')).toBeNull()
  })

  it('names a month outside the server’s year with its year', () => {
    expect(categoryMark(line(4, '1.00', 2), '1.00', '2025-11-01', 'Dining')?.label)
      .toBe('November 2025 Dining: 2 transactions, show them')
  })
})

describe('takeHomeMark (spec §11.2)', () => {
  it('counts the pay deposits while the household box holds the proposal’s figure', () => {
    const p = proposal()
    expect(takeHomeMark(p, { netPay: '8400', netPayByPerson: undefined }, [1], '2026-11-01')).toEqual({
      text: 'From 4 pay deposits', label: 'From 4 pay deposits: November take-home, show them',
    })
    expect(takeHomeMark(p, { netPay: '8400.01', netPayByPerson: undefined }, [1], '2026-11-01')).toBeNull()
    expect(takeHomeMark(p, { netPay: '', netPayByPerson: undefined }, [1], '2026-11-01')).toBeNull()
  })

  it('reads one deposit in the singular', () => {
    const p = proposal({ take_home: takeHome({ count: 1 }) })
    expect(takeHomeMark(p, { netPay: '8400.00', netPayByPerson: undefined }, [1], '2026-11-01')?.text).toBe('From 1 pay deposit')
  })

  it('needs every person’s box to hold their figure', () => {
    const p = proposal()
    const both = { netPay: '8400.00', netPayByPerson: { 1: '5200.00', 2: '3200.00' } }
    expect(takeHomeMark(p, both, [1, 2], '2026-11-01')).not.toBeNull()
    expect(takeHomeMark(p, { ...both, netPayByPerson: { 1: '5200.00', 2: '3100.00' } }, [1, 2], '2026-11-01')).toBeNull()
    expect(takeHomeMark(p, { ...both, netPayByPerson: undefined }, [1, 2], '2026-11-01')).toBeNull()
  })

  it('reads a person no deposit names alike blank or zero, and not with a figure', () => {
    const p = proposal({ take_home: takeHome({ value: '5200.00', count: 2, by_person: [{ person_id: 1, value: '5200.00' }] }) })
    const at = (sam: string) => takeHomeMark(p, { netPay: '5200.00', netPayByPerson: { 1: '5200.00', 2: sam } }, [1, 2], '2026-11-01')
    expect(at('')?.text).toBe('From 2 pay deposits')
    expect(at('0')?.text).toBe('From 2 pay deposits')
    expect(at('0.00')).not.toBeNull()
    expect(at('300.00')).toBeNull()
  })

  it('is never there when the proposal cannot fill the take-home', () => {
    const p = proposal({ take_home: takeHome({ unassigned_count: 1 }) })
    expect(takeHomeMark(p, { netPay: '8400.00', netPayByPerson: { 1: '5200.00', 2: '3200.00' } }, [1, 2], '2026-11-01')).toBeNull()
  })
})

describe('the lines above the table (spec §11.3)', () => {
  it('says where the figures come from', () => {
    expect(feedSentence(proposal().summary)).toBe('From 143 transactions on 6 accounts.')
    expect(feedSentence({ ...proposal().summary, transactions: 1, accounts: 1 })).toBe('From 1 transaction on 1 account.')
    // Only transactions added by hand: no account to name.
    expect(feedSentence({ ...proposal().summary, transactions: 2, accounts: 0 })).toBe('From 2 transactions.')
    expect(feedSentence({ ...proposal().summary, transactions: 0, accounts: 0 })).toBeNull()
  })

  it('counts what still needs the reader', () => {
    expect(unplacedSentence(4)).toBe('4 transactions still need a category.')
    expect(unplacedSentence(1)).toBe('1 transaction still needs a category.')
    expect(unassignedSentence(2)).toBe('2 pay deposits have no person yet.')
    expect(unassignedSentence(1)).toBe('1 pay deposit has no person yet.')
  })

  it('says the job recorded the month, dated in the house form', () => {
    expect(recordedSpendingSentence('2026-12-05')).toBe(
      "Recorded automatically on Dec 5 from your transactions. Add anything they miss and save, or confirm it's complete.",
    )
    expect(recordedSpendingSentence('2025-12-05')).toMatch(/^Recorded automatically on Dec 5, 2025 from/)
    // Without the day the job wrote, no other day stands in.
    expect(recordedSpendingSentence(null)).toBe(
      "Recorded automatically from your transactions. Add anything they miss and save, or confirm it's complete.",
    )
  })

  it('names transactions in a category no longer on screen', () => {
    const p = proposal({ lines: [line(4, '10.00', 3), line(9, '20.00', 2), line(8, '5.00', 1)] })
    expect(retiredLines(p, [4, 5])).toEqual({ count: 3, categoryIds: [9, 8] })
    expect(retiredLines(p, [4, 8, 9])).toEqual({ count: 0, categoryIds: [] })
    expect(retiredSentence(2)).toBe('2 transactions are in a category that is no longer active.')
    expect(retiredSentence(1)).toBe('1 transaction is in a category that is no longer active.')
  })

  it('says a repeated waiting sentence once', () => {
    expect(uniqueSentences(['Example Bank’s transactions are still arriving.', 'September has not ended.',
      'Example Bank’s transactions are still arriving.'])).toEqual([
      'Example Bank’s transactions are still arriving.', 'September has not ended.',
    ])
  })

  it('counts the categories that differ', () => {
    expect(categoriesDifferSentence(3)).toBe('3 categories differ from your transactions.')
    expect(categoriesDifferSentence(1)).toBe('1 category differs from your transactions.')
  })
})

describe('transactionsToUse (spec §11.3)', () => {
  it('fills the categories whose stored amount is not the line’s, unless the box holds it already', () => {
    const p = proposal({
      lines: [line(4, '612.40', 31, '600.00'), line(5, '88.10', 3, '88.10'), line(6, '20.00', 1, null), line(7, '5.00', 1, '4.00')],
    })
    const stored = { 4: '600.00', 5: '88.10', 6: '0.00', 7: '4.00' }
    const boxes = { 4: '600.00', 5: '88.10', 6: '0.00', 7: '5.00' }
    expect(transactionsToUse(p, boxes, stored, [4, 5, 6, 7])).toEqual({ 4: '612.40', 6: '20.00' })
  })

  it('leaves a box the reader typed in this visit as typed', () => {
    const p = proposal({ lines: [line(4, '612.40', 31, '600.00'), line(6, '1450.00', 2, '1500.00')] })
    const stored = { 4: '600.00', 6: '1500.00' }
    expect(transactionsToUse(p, { 4: '700', 6: '1500.00' }, stored, [4, 6])).toEqual({ 6: '1450.00' })
    // The stored figure written another way is still the stored figure.
    expect(transactionsToUse(p, { 4: '$600', 6: '1500' }, stored, [4, 6])).toEqual({ 4: '612.40', 6: '1450.00' })
    expect(transactionsToUse(p, { 4: '700', 6: '1400' }, stored, [4, 6])).toEqual({})
  })

  it('never fills a category that is not on screen', () => {
    const p = proposal({ lines: [line(9, '10.00', 1, '4.00')] })
    expect(transactionsToUse(p, { 4: '1.00' }, { 4: '1.00' }, [4])).toEqual({})
  })

  it('reads a line with no stored row and a value of zero as nothing to fill', () => {
    const p = proposal({ lines: [line(4, '0.00', 2, null)] })
    expect(transactionsToUse(p, { 4: '0.00' }, { 4: '0.00' }, [4])).toEqual({})
  })
})

describe('boxesMatch', () => {
  it('compares the boxes the way the dirty rule does', () => {
    expect(boxesMatch(
      { amounts: { 4: '612.4' }, netPay: '8400', netPayByPerson: undefined },
      { amounts: { 4: '612.40' }, netPay: '8400.00', netPayByPerson: undefined },
    )).toBe(true)
    expect(boxesMatch(
      { amounts: { 4: '612.41' }, netPay: '8400', netPayByPerson: undefined },
      { amounts: { 4: '612.40' }, netPay: '8400.00', netPayByPerson: undefined },
    )).toBe(false)
  })
})

describe('landProposal (spec §11.1: what an answer moves)', () => {
  const stored: FlowsBoxes = { amounts: { 4: '600.00', 5: '90.00' }, netPay: '8000.00', netPayByPerson: undefined }
  const nothing = blank([4, 5])
  const input = (over: Partial<Parameters<typeof landProposal>[0]>) => ({
    proposal: proposal(), spendingStored: false, stored: nothing, current: nothing, shown: nothing as FlowsBoxes | null,
    categoryIds: [4, 5], personIds: [1], ...over,
  })

  it('seeds a month with nothing stored: the boxes and the starting values both', () => {
    const landing = landProposal(input({}))
    const seed = { amounts: { 4: '612.40', 5: '88.10' }, netPay: '8400.00', netPayByPerson: undefined }
    expect(landing).toEqual({ boxes: seed, base: seed, shown: seed, prefilled: true })
  })

  it('moves only the starting values while a restored draft stands', () => {
    const landing = landProposal(input({ shown: null, current: { ...nothing, amounts: { 4: '1.00', 5: '0.00' } } }))
    expect(landing.boxes).toBeNull()
    expect(landing.shown).toBeNull()
    expect(landing.base?.amounts).toEqual({ 4: '612.40', 5: '88.10' })
  })

  it('shows a recorded month the proposal’s figures over the stored ones, which stay the base', () => {
    const landing = landProposal(input({
      proposal: proposal({ recorded_automatically: true }), spendingStored: true, stored, current: stored, shown: stored,
    }))
    expect(landing.base).toBeNull()
    expect(landing.prefilled).toBe(false)
    expect(landing.boxes).toEqual({ amounts: { 4: '612.40', 5: '88.10' }, netPay: '8400.00', netPayByPerson: undefined })
  })

  it('moves nothing on a month with the reader’s own figures', () => {
    const landing = landProposal(input({ spendingStored: true, stored, current: stored, shown: stored }))
    expect(landing).toEqual({ boxes: null, base: null, shown: stored, prefilled: false })
  })
})

describe('unsavedSeedSentence', () => {
  it('says the seed is filled in, not saved, and where it is saved', () => {
    expect(unsavedSeedSentence('2026-09-01')).toBe(
      "September's spending is filled in from your transactions but not saved yet — save it on the Spending step.",
    )
  })
})
