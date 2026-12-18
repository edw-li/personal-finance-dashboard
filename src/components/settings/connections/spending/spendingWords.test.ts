import { describe, expect, it } from 'vitest'
import { PEOPLE } from '../fixtures.testing'
import {
  accountName,
  compareCell,
  compareDifference,
  compareNote,
  compareTitle,
  countWords,
  detailLabel,
  headSentence,
  INACTIVE_SENTENCE,
  mapTitle,
  placeLink,
  readWords,
  ruleWords,
  rulesTitle,
  sameAccountWords,
  targetWords,
  typeWords,
  unplacedSentence,
} from './spendingWords'
import { CATEGORIES, feed, feedAccount, mapRow, rule, spending } from './spendingFixtures.testing'

// Every sentence of the Spending card (spending-from-transactions spec §10.1–§10.5), pinned word for
// word: the guide quotes them. Invented names and figures only.

describe('headSentence (§10.1)', () => {
  it('says how many accounts count, how many transactions are read, and how far back', () => {
    expect(headSentence(spending())).toBe(
      'Transactions from 2 accounts count as spending; 654 read so far, back to Jan 3, 2025.',
    )
  })

  it('writes the count in the house number format', () => {
    expect(headSentence(spending({ counts: { transactions: 2140, unplaced: 0, unplaced_months: [] } }))).toBe(
      'Transactions from 2 accounts count as spending; 2,140 read so far, back to Jan 3, 2025.',
    )
  })

  it('reaches back only as far as a counting account goes', () => {
    // The savings account (not counting) reaches Dec 30, 2024; the card says the counting ones' day.
    const card = spending({
      accounts: [feedAccount(7, { oldest_on: '2025-03-01' }), feedAccount(9, { counts: false, default_counts: false, oldest_on: '2024-12-30' })],
    })
    expect(headSentence(card)).toBe('Transactions from 1 account count as spending; 654 read so far, back to Mar 1, 2025.')
  })

  it('says none are read yet when nothing has arrived', () => {
    const card = spending({
      accounts: [feedAccount(7, { transactions: 0, oldest_on: null, newest_on: null })],
      counts: { transactions: 0, unplaced: 0, unplaced_months: [] },
    })
    expect(headSentence(card)).toBe('Transactions from 1 account count as spending; none read yet.')
  })

  it('leaves the day out when no counting account has one', () => {
    const card = spending({ accounts: [feedAccount(7, { oldest_on: null })] })
    expect(headSentence(card)).toBe('Transactions from 1 account count as spending; 654 read so far.')
  })

  // Review: an account under a login that does not share transactions gives none, whatever its
  // switch says, so the sentence leaves it out.
  it('leaves out an account whose login does not share transactions', () => {
    const card = spending({
      accounts: [
        feedAccount(7, { connection_id: 2 }),
        feedAccount(11, { connection_id: 5, institution_name: 'Example Card Co', name: 'Card', mask: '2222', transactions: 0, oldest_on: null }),
      ],
      feeds: [feed({ connection_id: 2 }), feed({ connection_id: 5, institution_name: 'Example Card Co', status: 'none' })],
    })
    expect(headSentence(card)).toBe('Transactions from 1 account count as spending; 654 read so far, back to Jan 3, 2025.')
  })

  it('says no counting account’s login shares transactions when that is so', () => {
    const card = spending({
      accounts: [feedAccount(7, { transactions: 0, oldest_on: null })],
      feeds: [feed({ status: 'none' })],
      counts: { transactions: 0, unplaced: 0, unplaced_months: [] },
    })
    expect(headSentence(card)).toBe('No account that counts as spending is under a login that shares its transactions.')
  })

  it('still counts an account whose login has not been read yet, or is still arriving', () => {
    const card = spending({
      accounts: [feedAccount(7, { connection_id: 2 }), feedAccount(8, { connection_id: 3, name: 'Card', mask: '2222' })],
      feeds: [feed({ connection_id: 2, status: 'waiting' })],
    })
    expect(headSentence(card)).toMatch(/^Transactions from 2 accounts count as spending/)
  })

  it('says so when no linked account counts', () => {
    expect(headSentence(spending({ accounts: [feedAccount(9, { counts: false, default_counts: false })] }))).toBe(
      'No linked account counts as spending yet.',
    )
    expect(headSentence(spending({ accounts: [] }))).toBe('No linked account counts as spending yet.')
  })
})

describe('unplacedSentence and placeLink (§10.1)', () => {
  it('counts what needs a category, one and many', () => {
    expect(unplacedSentence(12)).toBe('12 transactions need a category.')
    expect(unplacedSentence(1)).toBe('1 transaction needs a category.')
    expect(unplacedSentence(1204)).toBe('1,204 transactions need a category.')
    expect(unplacedSentence(0)).toBeNull()
  })

  it('goes to the Transactions view on the newest month that holds one, filtered to them', () => {
    expect(placeLink(spending())).toEqual({
      to: '/spending?section=transactions&month=2026-11-01&state=unplaced',
      text: 'Place them →',
    })
    expect(placeLink(spending({ counts: { transactions: 9, unplaced: 1, unplaced_months: ['2026-09-01'] } }))).toEqual({
      to: '/spending?section=transactions&month=2026-09-01&state=unplaced',
      text: 'Place it →',
    })
  })

  it('leaves the month to the view when the server names none', () => {
    expect(placeLink(spending({ counts: { transactions: 9, unplaced: 2, unplaced_months: [] } })).to).toBe(
      '/spending?section=transactions&state=unplaced',
    )
  })
})

describe('the accounts table’s words (§10.2)', () => {
  it('names the login and the account with its mask', () => {
    expect(accountName(feedAccount(7))).toBe('Example Bank · Everyday Checking ··1234')
    expect(accountName(feedAccount(7, { mask: null }))).toBe('Example Bank · Everyday Checking')
  })

  it('says the provider’s type in words', () => {
    expect(typeWords(feedAccount(8, { subtype: 'credit_card', kind: 'credit' }))).toBe('credit card')
    expect(typeWords(feedAccount(8, { subtype: null, kind: 'credit' }))).toBe('credit')
  })

  it('says an account is also linked through another login, and what that means', () => {
    expect(sameAccountWords(feedAccount(7))).toBeNull()
    // On its default it is counted under the other login, and fills the days before that one's
    // history starts (spec §6.1).
    expect(sameAccountWords(feedAccount(11, { default_counts: false, counts: false, same_as: 7 }))).toBe(
      'Also linked through another login and counted there. This one is used only for the days before that login’s history starts.',
    )
    // Switched off by the reader's own word, it fills nothing either.
    expect(sameAccountWords(feedAccount(11, { default_counts: false, counts: false, by_default: false, same_as: 7 }))).toBe(
      'Also linked through another login and counted there only. Switched off here, it fills no earlier days.',
    )
    expect(sameAccountWords(feedAccount(11, { default_counts: false, counts: true, by_default: false, same_as: 7 }))).toBe(
      'Also linked through another login and counted from both. Turn one off if they are the same account.',
    )
  })

  it('says what has been read, the login’s feed first', () => {
    expect(readWords(feedAccount(7), feed())).toBe('412 since Jan 3, 2025')
    expect(readWords(feedAccount(7, { transactions: 1204 }), feed({ status: 'recent' }))).toBe('1,204 since Jan 3, 2025')
    expect(readWords(feedAccount(7), feed({ status: 'none' }))).toBe('This login does not share transactions')
    expect(readWords(feedAccount(7, { transactions: 0 }), feed({ status: 'waiting' }))).toBe('History still arriving')
    expect(readWords(feedAccount(7, { transactions: 0, oldest_on: null }), feed())).toBe('None yet')
    // Linked, never read: no feed row yet.
    expect(readWords(feedAccount(7, { transactions: 0, oldest_on: null }), undefined)).toBe('None yet')
    expect(readWords(feedAccount(7, { oldest_on: null }), feed())).toBe('412')
  })
})

describe('placement words (§10.3, §10.4)', () => {
  it('names a category, take-home with or without a person, and not counted', () => {
    expect(targetWords('category', 4, null, CATEGORIES, PEOPLE)).toBe('Groceries')
    expect(targetWords('category', 8, null, CATEGORIES, PEOPLE)).toBe('Old Hobbies')
    expect(targetWords('category', 99, null, CATEGORIES, PEOPLE)).toBe('a removed category')
    expect(targetWords('take_home', null, 1, CATEGORIES, PEOPLE)).toBe('Take-home pay, Alex')
    expect(targetWords('take_home', null, null, CATEGORIES, PEOPLE)).toBe('Take-home pay')
    expect(targetWords('take_home', null, 42, CATEGORIES, PEOPLE)).toBe('Take-home pay')
    expect(targetWords('not_counted', null, null, CATEGORIES, PEOPLE)).toBe('Not counted')
  })

  it('says a rule in words', () => {
    expect(ruleWords(rule(), CATEGORIES, PEOPLE)).toBe('Example Market → Groceries')
    expect(ruleWords(rule({ match: 'text', label: 'city water', category_id: 6 }), CATEGORIES, PEOPLE)).toBe(
      'Description contains “city water” → Bills',
    )
    expect(
      ruleWords(rule({ label: 'Example Corp Payroll', target: 'take_home', category_id: null, person_id: 1 }), CATEGORIES, PEOPLE),
    ).toBe('Example Corp Payroll → Take-home pay, Alex')
    expect(ruleWords(rule({ category_id: 99 }), CATEGORIES, PEOPLE)).toBe('Example Market → a removed category')
  })

  it('counts transactions, one and many and none', () => {
    expect(countWords(31)).toBe('31 transactions')
    expect(countWords(1)).toBe('1 transaction')
    expect(countWords(0)).toBe('No transactions')
    expect(countWords(2140)).toBe('2,140 transactions')
  })

  it('titles the two disclosures with their counts', () => {
    expect(mapTitle(38)).toBe('How Plaid’s categories become yours · 38')
    expect(rulesTitle(9)).toBe('Your rules · 9')
    expect(rulesTitle(0)).toBe('Your rules · 0')
  })

  it('shows a list row by its detailed half under its primary', () => {
    expect(detailLabel(mapRow())).toBe('Groceries')
    // A label that does not start with its primary is shown whole.
    expect(detailLabel(mapRow({ label: 'Groceries and more' }))).toBe('Groceries and more')
  })
})

describe('the comparison (§10.5)', () => {
  it('says how far back the transactions reach and what a typed month holds that they cannot', () => {
    expect(compareTitle).toBe('How it compares with what you entered')
    expect(compareNote('2025-01-03')).toBe(
      'Transactions cover these accounts from Jan 3, 2025. A month you entered by hand includes cards and cash the feed cannot see.',
    )
    expect(compareNote(null)).toBe(
      'No counting account has a transaction yet. A month you entered by hand includes cards and cash the feed cannot see.',
    )
  })

  it('writes a cell as entered over from transactions, a dash for a missing side', () => {
    expect(compareCell('640.00', '612.40')).toEqual(['$640.00', '$612.40'])
    expect(compareCell(null, '612.40')).toEqual(['—', '$612.40'])
    expect(compareCell('640.00', null)).toEqual(['$640.00', '—'])
    expect(compareCell('-12.00', '0.00')).toEqual(['-$12.00', '$0.00'])
  })

  it('marks a difference of more than a dollar, in cents, never at a dollar exactly', () => {
    expect(compareDifference('640.00', '612.40')).toBe('$27.60')
    expect(compareDifference('212.00', '212.50')).toBeNull()
    expect(compareDifference('212.00', '213.00')).toBeNull()
    expect(compareDifference('212.00', '213.01')).toBe('$1.01')
    expect(compareDifference('0.10', '0.30')).toBeNull()
    // A missing side is nothing on that side.
    expect(compareDifference(null, '45.00')).toBe('$45.00')
    expect(compareDifference('0.50', null)).toBeNull()
    expect(compareDifference(null, null)).toBeNull()
    expect(compareDifference('-20.00', '5.00')).toBe('$25.00')
  })
})

describe('the card before anything is linked', () => {
  it('says what it would do and when it starts', () => {
    expect(INACTIVE_SENTENCE).toBe(
      'Once a bank or card login is linked, the dashboard reads its transactions each day, puts each one in your categories, and on the 5th fills in last month’s spending for you to confirm.',
    )
  })
})
