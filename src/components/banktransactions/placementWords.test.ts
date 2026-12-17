import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetServerTodayForTests, setServerToday } from '../../utils/productToday'
import { byHand, CATEGORIES, PEOPLE, payDeposit, txn, unplaced } from './fixtures.testing'
import {
  accountWords,
  amountWords,
  decodeWhere,
  dialogTitle,
  emptyWords,
  encodeWhere,
  filterOptions,
  howWords,
  monthHeading,
  movedWords,
  NO_TRANSACTIONS,
  offerQuestion,
  selectName,
  selectOptions,
  transactionName,
  updateLinkWords,
  whereOptions,
} from './placementWords'

beforeEach(() => setServerToday('2026-12-17'))
afterEach(() => resetServerTodayForTests())

describe('how a transaction was placed', () => {
  it('says each way in words, and only the one that needs the reader in the attention tone', () => {
    expect(howWords(txn({ placement: { target: 'category', category_id: 4, person_id: null, how: 'you', rule_id: null } })))
      .toEqual({ text: 'You chose this', attention: false })
    expect(howWords(txn({ placement: { target: 'category', category_id: 4, person_id: null, how: 'rule', rule_id: 3 } })))
      .toEqual({ text: 'Your rule for Example Market', attention: false })
    // The server's own words for the rule win: a text rule can place what would offer a merchant rule.
    expect(howWords(txn({ placement: { target: 'category', category_id: 4, person_id: null, how: 'rule', rule_id: 8, rule_label: 'city water' } })))
      .toEqual({ text: 'Your rule for city water', attention: false })
    expect(howWords(txn({ placement: { target: 'category', category_id: 4, person_id: null, how: 'list', rule_id: null } })))
      .toEqual({ text: 'Plaid calls it Groceries', attention: false })
    expect(howWords(txn())).toEqual({ text: 'Plaid calls it Groceries (suggested match)', attention: false })
    expect(howWords(txn({ placement: { target: 'not_counted', category_id: null, person_id: null, how: 'account', rule_id: null } })))
      .toEqual({ text: 'Its account is not counted', attention: false })
    expect(howWords(txn({ currency: 'CAD', placement: { target: 'not_counted', category_id: null, person_id: null, how: 'currency', rule_id: null } })))
      .toEqual({ text: 'Not in US dollars', attention: false })
    expect(howWords(unplaced())).toEqual({ text: 'Needs a category', attention: true })
  })

  it('names a rule by the transaction itself when it offers no rule of its own', () => {
    const placed = { target: 'category' as const, category_id: 6, person_id: null, how: 'rule' as const, rule_id: 2 }
    expect(howWords(txn({ rule_offer: null, merchant: null, description: 'CITY WATER', placement: placed })).text)
      .toBe('Your rule for CITY WATER')
  })

  it('reads Plaid’s whole label when it has no detailed half, and says so when it has none', () => {
    const list = { target: 'category' as const, category_id: 5, person_id: null, how: 'list' as const, rule_id: null }
    expect(howWords(txn({ plaid_category: 'Entertainment', placement: list })).text).toBe('Plaid calls it Entertainment')
    expect(howWords(txn({ plaid_category: null, placement: list })).text).toBe('Placed by Plaid’s category')
  })
})

describe('the transaction in words', () => {
  it('is its merchant, else its description', () => {
    expect(transactionName(txn())).toBe('Example Market')
    expect(transactionName(byHand())).toBe('Cash at the farmers market')
    expect(transactionName(txn({ merchant: '  ' }))).toBe('EXAMPLE MARKET 0042')
  })

  it('names the account with its institution and mask, and Plaid’s category after it', () => {
    expect(accountWords(txn())).toBe('Example Bank · Everyday Checking ··1234 · Food and drink · Groceries')
    expect(accountWords(txn({ account: { ...txn().account!, mask: null }, plaid_category: null })))
      .toBe('Example Bank · Everyday Checking')
    expect(accountWords(byHand())).toBe('Added by hand')
  })

  it('says money out plainly and money in with a plus and the word for screen readers', () => {
    expect(amountWords(txn())).toEqual({ sign: '', figure: '$54.10', incoming: false })
    expect(amountWords(payDeposit())).toEqual({ sign: '+', figure: '$2,600.00', incoming: true })
    expect(amountWords(txn({ amount: '0.00' }))).toEqual({ sign: '', figure: '$0.00', incoming: false })
    expect(amountWords(txn({ amount: '-0.50' }))).toEqual({ sign: '+', figure: '$0.50', incoming: true })
  })

  it('never prints a dollar sign on another currency', () => {
    expect(amountWords(txn({ amount: '1234.5', currency: 'CAD' }))).toEqual({ sign: '', figure: '1,234.50 CAD', incoming: false })
    expect(amountWords(txn({ amount: '12.00', currency: 'USD' })).figure).toBe('$12.00')
  })

  it('names the select for the transaction it places', () => {
    expect(selectName(txn())).toBe('Where it goes: Example Market, Nov 28, $54.10')
    expect(selectName(payDeposit())).toBe('Where it goes: Example Corp Payroll, Nov 28, $2,600.00 in')
    // A day outside the server's year carries its year.
    expect(selectName(txn({ spent_on: '2025-03-04' }))).toBe('Where it goes: Example Market, Mar 4, 2025, $54.10')
  })
})

describe('the select', () => {
  it('offers the active categories in their order, take-home per person in a household of two, then Not counted', () => {
    expect(whereOptions(CATEGORIES, PEOPLE)).toEqual([
      { value: 'category:4', label: 'Groceries' },
      { value: 'category:5', label: 'Dining' },
      { value: 'category:6', label: 'Bills' },
      { value: 'take_home:1', label: 'Take-home pay · Alex' },
      { value: 'take_home:2', label: 'Take-home pay · Sam' },
      { value: 'not_counted', label: 'Not counted' },
    ])
  })

  it('offers one Take-home pay with no person in a household of one or none', () => {
    for (const people of [[PEOPLE[0]], []]) {
      const options = whereOptions(CATEGORIES, people)
      expect(options.filter((o) => o.value.startsWith('take_home'))).toEqual([{ value: 'take_home', label: 'Take-home pay' }])
    }
    expect(whereOptions([], [])).toEqual([
      { value: 'take_home', label: 'Take-home pay' },
      { value: 'not_counted', label: 'Not counted' },
    ])
  })

  it('encodes a placement and reads it back', () => {
    const perPerson = true
    expect(encodeWhere({ target: 'category', category_id: 4, person_id: null }, perPerson)).toBe('category:4')
    expect(encodeWhere({ target: 'take_home', category_id: null, person_id: 2 }, perPerson)).toBe('take_home:2')
    expect(encodeWhere({ target: 'take_home', category_id: null, person_id: null }, perPerson)).toBe('take_home')
    expect(encodeWhere({ target: 'take_home', category_id: null, person_id: 2 }, false)).toBe('take_home')
    expect(encodeWhere({ target: 'not_counted', category_id: null, person_id: null }, perPerson)).toBe('not_counted')
    expect(encodeWhere({ target: null, category_id: null, person_id: null }, perPerson)).toBe('')
    expect(decodeWhere('category:4')).toEqual({ target: 'category', category_id: 4, person_id: null })
    expect(decodeWhere('take_home:2')).toEqual({ target: 'take_home', category_id: null, person_id: 2 })
    expect(decodeWhere('take_home')).toEqual({ target: 'take_home', category_id: null, person_id: null })
    expect(decodeWhere('not_counted')).toEqual({ target: 'not_counted', category_id: null, person_id: null })
    expect(decodeWhere('automatic')).toEqual({ target: null, category_id: null, person_id: null })
  })

  it('adds Back to automatic only for a feed transaction the reader decided', () => {
    const decided = txn({ decided: true, placement: { target: 'category', category_id: 5, person_id: null, how: 'you', rule_id: null } })
    expect(selectOptions(decided, CATEGORIES, PEOPLE).at(-1)).toEqual({ value: 'automatic', label: 'Back to automatic' })
    expect(selectOptions(txn(), CATEGORIES, PEOPLE).some((o) => o.value === 'automatic')).toBe(false)
    // One added by hand has nothing automatic to go back to.
    expect(selectOptions(byHand(), CATEGORIES, PEOPLE).some((o) => o.value === 'automatic')).toBe(false)
  })

  it('leads with a prompt only while the transaction needs the reader', () => {
    expect(selectOptions(unplaced(), CATEGORIES, PEOPLE)[0]).toEqual({ value: '', label: 'Choose where it goes', disabled: true })
    expect(selectOptions(txn(), CATEGORIES, PEOPLE)[0].value).toBe('category:4')
  })

  it('still shows a retired category, a removed one, and take-home with no person as the current value', () => {
    const retired = txn({ placement: { target: 'category', category_id: 9, person_id: null, how: 'rule', rule_id: 1 } })
    expect(selectOptions(retired, CATEGORIES, PEOPLE)).toContainEqual({ value: 'category:9', label: 'Hobbies (retired)' })
    const gone = txn({ placement: { target: 'category', category_id: 99, person_id: null, how: 'list', rule_id: null } })
    expect(selectOptions(gone, CATEGORIES, PEOPLE)).toContainEqual({ value: 'category:99', label: 'A removed category' })
    const nobody = payDeposit({ placement: { target: 'take_home', category_id: null, person_id: null, how: 'suggested', rule_id: null } })
    expect(selectOptions(nobody, CATEGORIES, PEOPLE)).toContainEqual({ value: 'take_home', label: 'Take-home pay · no person yet' })
    // Nothing extra when the current value is already offered.
    expect(selectOptions(txn(), CATEGORIES, PEOPLE)).toEqual(whereOptions(CATEGORIES, PEOPLE))
  })
})

describe('the rule offer', () => {
  it('asks in words for each of the three targets', () => {
    const offer = txn().rule_offer!
    expect(offerQuestion(offer, { target: 'category', category_id: 5, person_id: null }, CATEGORIES, PEOPLE))
      .toBe('Always put Example Market in Dining?')
    const pay = payDeposit().rule_offer!
    expect(offerQuestion(pay, { target: 'take_home', category_id: null, person_id: 1 }, CATEGORIES, PEOPLE))
      .toBe('Always count Example Corp Payroll as take-home pay for Alex?')
    expect(offerQuestion(pay, { target: 'take_home', category_id: null, person_id: null }, CATEGORIES, PEOPLE))
      .toBe('Always count Example Corp Payroll as take-home pay?')
    expect(offerQuestion(offer, { target: 'not_counted', category_id: null, person_id: null }, CATEGORIES, PEOPLE))
      .toBe('Never count Example Market?')
  })

  it('says how many others moved, and that the rule was saved when none did', () => {
    expect(movedWords('Example Market', 6)).toBe('Moved 6 other Example Market transactions.')
    expect(movedWords('Example Market', 1)).toBe('Moved 1 other Example Market transaction.')
    expect(movedWords('Example Market', 0)).toBe('Saved the rule.')
  })
})

describe('the list around the rows', () => {
  it('titles the dialog by the month, with the year only outside the server’s year', () => {
    expect(dialogTitle('2026-11-01')).toBe('November transactions')
    expect(dialogTitle('2025-11-01')).toBe('November 2025 transactions')
  })

  it('labels the filter with the server’s counts', () => {
    expect(filterOptions({ all: 143, unplaced: 4, not_counted: 21, counted: 118 })).toEqual([
      { value: 'all', label: 'All', badge: ' 143' },
      { value: 'unplaced', label: 'To place', badge: ' 4' },
      { value: 'counted', label: 'Counted', badge: ' 118' },
      { value: 'not_counted', label: 'Not counted', badge: ' 21' },
    ])
    expect(filterOptions({ all: 2140, unplaced: 0, not_counted: 0, counted: 2140 })[0].badge).toBe(' 2,140')
    expect(filterOptions(null).map((o) => o.badge)).toEqual([undefined, undefined, undefined, undefined])
  })

  it('says an empty month by name and an empty filter plainly', () => {
    expect(emptyWords('2026-11-01', false)).toBe('No transactions in November.')
    expect(emptyWords('2026-11-01', true)).toBe('Nothing here.')
  })

  it('points at the month’s own monthly update', () => {
    expect(updateLinkWords('2026-11-01')).toEqual({
      line: 'Placing transactions saves no amount. November’s spending is entered and saved in the Monthly update.',
      link: 'Open November’s monthly update →',
      href: '/update?month=2026-11-01&step=spending',
    })
  })

  it('heads the stepper with the month and its year, every year', () => {
    expect(monthHeading('2026-11-01')).toBe('November 2026')
    expect(monthHeading('2025-01-01')).toBe('January 2025')
  })

  it('says when nothing is stored at all, and where to link an account', () => {
    expect(NO_TRANSACTIONS).toEqual({
      line: 'No linked account shares its transactions yet.',
      link: 'Open Connections',
      href: '/connections',
    })
  })
})
