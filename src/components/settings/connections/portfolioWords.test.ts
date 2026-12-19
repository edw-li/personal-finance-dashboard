import { describe, expect, it } from 'vitest'
import type { PreviewRowOut } from '../../../api/connections'
import { external, login, portfolioLink, previewRow } from './fixtures.testing'
import {
  accountName,
  carriedWords,
  awardRestWords,
  keptBy,
  leftOutWords,
  linkSubtitle,
  linkTitle,
  linkedAccountsNote,
  moneyChange,
  optionLabel,
  pairLabel,
  perShare,
  portfolioNote,
  saveLabel,
  tileWords,
  unlinkTitle,
  whatHappens,
} from './portfolioWords'

// The Portfolio column's and the link dialog's sentences (portfolio positions spec §9), each pinned
// alone. Invented accounts, tickers and figures only.

describe('the Portfolio cell’s note', () => {
  it('says nothing for an account that cannot keep Portfolio, or holds nothing', () => {
    expect(portfolioNote(external(5))).toBeNull()
    expect(portfolioNote(external(5, { portfolio_eligible: true, portfolio_holdings: 0 }))).toBeNull()
    expect(portfolioNote(external(5, { portfolio_eligible: true, portfolio_holdings: null }))).toBeNull()
  })

  it('counts the holdings of an unlinked account that are not on the page', () => {
    expect(portfolioNote(external(5, { portfolio_eligible: true, portfolio_holdings: 6 }))).toBe('6 holdings, not on the page')
    expect(portfolioNote(external(5, { portfolio_eligible: true, portfolio_holdings: 1 }))).toBe('1 holding, not on the page')
  })

  it('names the stand-ins of a linked account', () => {
    const linked = (stand_ins: string[]) =>
      external(5, { portfolio_eligible: true, portfolio_holdings: 4, portfolio: portfolioLink({ stand_ins }) })
    expect(portfolioNote(linked(['ACMX']))).toBe('1 fund shown as ACMX')
    expect(portfolioNote(linked(['ACMX', 'ACMT']))).toBe('2 funds shown as ACMX and ACMT')
    expect(portfolioNote(linked([]))).toBeNull()
  })

  it('says an awards link is divided by the ESPP lots', () => {
    const awards = external(5, { portfolio_eligible: true, portfolio: portfolioLink({ rest_account: 'Example Awards' }) })
    expect(portfolioNote(awards)).toBe('divided by your ESPP lots')
  })

  it('gives a paused link’s reason before anything else', () => {
    const paused = external(5, {
      portfolio_eligible: true,
      portfolio: portfolioLink({ status: 'paused', paused_reason: 'Review this link to start it again.', stand_ins: ['ACMX'] }),
    })
    expect(portfolioNote(paused)).toBe('Review this link to start it again.')
    const bare = external(5, { portfolio_eligible: true, portfolio: portfolioLink({ status: 'paused', paused_reason: null }) })
    expect(portfolioNote(bare)).toBe('Paused')
  })
})

describe('the Portfolio select’s words', () => {
  it('names an awards pair and an account kept by another brokerage account', () => {
    expect(pairLabel(portfolioLink({ account: 'Example ESPP', rest_account: 'Example Awards' }))).toBe('Example ESPP + Example Awards')
    expect(optionLabel('Example Taxable', undefined)).toBe('Example Taxable')
    expect(optionLabel('Example Taxable', 'Individual ··1234')).toBe('Example Taxable (kept by Individual ··1234)')
  })

  it('maps each label another account keeps to that account, leaving the asking account out', () => {
    const logins = [
      login({
        id: 2,
        provider: 'snaptrade',
        accounts: [
          external(5, { name: 'Individual', mask: '1234', portfolio: portfolioLink({ account: 'Example Taxable' }) }),
          external(6, { name: 'Awards', mask: null, portfolio: portfolioLink({ account: 'Example ESPP', rest_account: 'Example Awards' }) }),
          external(7, { name: 'Roth', mask: null }),
        ],
      }),
    ]
    expect([...keptBy(logins, 7)]).toEqual([
      ['Example Taxable', 'Individual ··1234'],
      ['Example ESPP', 'Awards'],
      ['Example Awards', 'Awards'],
    ])
    expect([...keptBy(logins, 5)].map(([label]) => label)).toEqual(['Example ESPP', 'Example Awards'])
    expect(accountName(external(5, { name: 'Individual', mask: '1234' }))).toBe('Individual ··1234')
  })
})

describe('the link dialog’s words', () => {
  it('titles the dialog and its save, one account or two', () => {
    expect(linkTitle('Example Taxable')).toBe('Keep Example Taxable up to date')
    expect(saveLabel('Example Taxable', false)).toBe('Keep Example Taxable up to date')
    expect(saveLabel('Example ESPP', true)).toBe('Keep both up to date')
    expect(unlinkTitle(portfolioLink({ account: 'Example Taxable' }))).toBe('Stop keeping Example Taxable up to date?')
    expect(unlinkTitle(portfolioLink({ account: 'Example ESPP', rest_account: 'Example Awards' }))).toBe(
      'Stop keeping Example ESPP and Example Awards up to date?',
    )
  })

  it('says a link is not moved in place: plainly on a review, and against the account asked for in the cell', () => {
    const one = portfolioLink({ account: 'Example Taxable' })
    const two = portfolioLink({ account: 'Example ESPP', rest_account: 'Example Awards' })
    expect(linkedAccountsNote('Individual ··1234', one, 'Example Taxable')).toBe(
      'To keep a different Portfolio account up to date, choose Not on Portfolio first, then link it again.',
    )
    expect(linkedAccountsNote('Awards', two, 'Example ESPP')).toBe(
      'To keep different Portfolio accounts up to date, choose Not on Portfolio first, then link it again.',
    )
    expect(linkedAccountsNote('Individual ··1234', one, 'Example Roth')).toBe(
      'Individual ··1234 already keeps Example Taxable up to date. To keep Example Roth up to date instead, choose Not on Portfolio first, then link it again.',
    )
    expect(linkedAccountsNote('Awards', two, null)).toBe(
      'Awards already keeps Example ESPP and Example Awards up to date. To keep a new Portfolio account up to date instead, choose Not on Portfolio first, then link it again.',
    )
  })

  it('says where the figures come from and when they were read', () => {
    expect(linkSubtitle('Example Brokerage', 'Individual', null, '2026-12-18')).toBe('From Example Brokerage · Individual · read Dec 18, 2026')
    expect(linkSubtitle('Example Brokerage', 'Individual', '2020-01-20T14:00:00Z', '2020-01-20')).toMatch(
      /^From Example Brokerage · Individual · read on Jan 20, 2020 at /,
    )
    expect(linkSubtitle(null, null, null, null)).toBeUndefined()
  })

  it('words the five tiles in their order, and a total before and after', () => {
    expect(tileWords({ same: 5, shares: 2, cost: 1, removed: 1, added: 0 })).toEqual([
      { key: 'same', count: 5, text: 'stay as they are' },
      { key: 'shares', count: 2, text: 'share counts change' },
      { key: 'cost', count: 1, text: 'average cost changes' },
      { key: 'removed', count: 1, text: 'no longer held' },
      { key: 'added', count: 0, text: 'added' },
    ])
    // One of a kind is said in the singular.
    expect(tileWords({ same: 1, shares: 1, cost: 0, removed: 0, added: 1 }).map((tile) => tile.text)).toEqual([
      'stays as it is', 'share count changes', 'average costs change', 'no longer held', 'added',
    ])
    expect(moneyChange('Cost basis', '1000.00', '1200.00')).toBe('Cost basis $1,000.00 → $1,200.00')
    expect(moneyChange('Value at today’s prices', null, '1700.00')).toBe('Value at today’s prices — → $1,700.00')
  })

  it('says what happens to each row', () => {
    const row = (overrides: Partial<PreviewRowOut>) => previewRow(overrides)
    const by = 'Example Brokerage'
    expect(whatHappens(row({ status: 'same' }), by)).toBe('Stays as it is')
    expect(whatHappens(row({ status: 'shares' }), by)).toBe('Shares follow Example Brokerage')
    expect(
      whatHappens(
        row({ status: 'shares', before: { shares: '10', avg_cost: '20.0000', cost: '200.00' }, after: { shares: '12', avg_cost: '20.5000', cost: '246.00' } }),
        by,
      ),
    ).toBe('Shares and average cost follow Example Brokerage')
    // A count the brokerage does not report as it stands says how it is worked out, and a cost the
    // brokerage does not report says where it comes from.
    const moved = { before: { shares: '10', avg_cost: '20.0000', cost: '200.00' }, after: { shares: '12', avg_cost: '20.5000', cost: '246.00' } }
    const standIn = { units: '30', price: '10.0000', value: '300.00', quote: '25.0000', suggested: true }
    expect(whatHappens(row({ status: 'shares', ...moved, cost_source: 'carried', stand_in: standIn, ticker: 'ACMX' }), by)).toBe(
      'Shares from Example Brokerage’s units, shown as ACMX; cost carried in dollars',
    )
    expect(whatHappens(row({ status: 'shares', stand_in: standIn, ticker: 'ACMX' }), by)).toBe(
      'Shares from Example Brokerage’s units, shown as ACMX',
    )
    expect(whatHappens(row({ status: 'shares', ...moved, part: 'rest', cost_source: 'carried' }), by)).toBe(
      'Shares are what Example Brokerage holds less ESPP; cost carried in dollars',
    )
    expect(whatHappens(row({ status: 'shares', ...moved, part: 'rest', cost_source: 'none' }), by)).toBe(
      'Shares are what Example Brokerage holds less ESPP; no cost',
    )
    expect(whatHappens(row({ status: 'shares', ...moved, part: 'espp', cost_source: 'lots' }), by)).toBe(
      'Shares and average cost from your ESPP lots',
    )
    expect(whatHappens(row({ status: 'cost' }), by)).toBe('Average cost follows Example Brokerage')
    expect(whatHappens(row({ status: 'cost', cost_source: 'lots' }), by)).toBe('Average cost from your ESPP lots')
    expect(whatHappens(row({ status: 'cost', cost_source: 'carried' }), by)).toBe('Cost carried in dollars')
    expect(whatHappens(row({ status: 'added' }), by)).toBe('Added')
    expect(whatHappens(row({ status: 'added', new_security: true, ticker: 'ACMX' }), by)).toBe('Added, with ACMX as a new security')
    expect(whatHappens(row({ status: 'removed', kept: false }), by)).toBe('Removed: no longer held')
    expect(whatHappens(row({ status: 'removed', kept: true }), by)).toBe('Kept as a typed row')
    expect(whatHappens(row({ status: 'removed', kept: false, realized: '35.10' }), by)).toBe(
      'Removed: no longer held. Its realized gain of $35.10 stops showing',
    )
    expect(whatHappens(row({ status: 'left_off' }), by)).toBe('Left off the page')
    expect(whatHappens(row({ status: 'needs_choice' }), by)).toBe('Choose what it is shown as')
    expect(whatHappens(row({ status: 'unvalued' }), by)).toBe('Left as it is: no price to value it by')
  })

  it('says how a carried cost is made up, an estimate as one', () => {
    expect(carriedWords(null)).toBeNull()
    expect(carriedWords({ before: '1200.00', added: '300.00', estimate: true, parts: [] })).toBe('$1,200.00 typed + $300.00 since, an estimate')
    expect(carriedWords({ before: null, added: '300.00', estimate: false, parts: [] })).toBe('$300.00 since')
  })

  it('gives a price per share its cents, and up to four places', () => {
    expect(perShare('20.0000')).toBe('$20.00')
    expect(perShare('20.5')).toBe('$20.50')
    expect(perShare('1234.5678')).toBe('$1,234.5678')
    expect(perShare(null)).toBe('—')
  })

  it('says the award shares and the cash left off', () => {
    expect(awardRestWords({ ticker: 'ACME', held: '120', lot_units: '42.5', lots: [], deposits_read: true })).toBe('120 held − 42.5 ESPP')
    expect(leftOutWords({ symbol: 'CASHX', name: 'Core Money Market', value: '250.00' })).toBe(
      'CASHX, the account’s cash position ($250.00), is left off the page.',
    )
  })
})
