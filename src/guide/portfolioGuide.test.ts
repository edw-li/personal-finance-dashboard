import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { GUIDE } from './content'
import type { GuideCard, GuideTask } from './types'

// Portfolio kept up to date from linked brokerage accounts (2026-12-18 portfolio positions spec §11):
// the ledger task stays and lands on Transactions; a task links a brokerage account from the
// Connections page's Portfolio column and reads the result on Positions; a task sets a figure of the
// reader's own; and the Connections card names its Portfolio column. guideContent.test.ts fences
// every **label** and link against the UI; this pins that each thing is said, and where each lands.
const cards: GuideCard[] = GUIDE.flatMap((chapter) => chapter.cards)
const portfolio = cards.find((card) => card.id === 'page-portfolio')
const connections = cards.find((card) => card.id === 'page-connections')
const task = (id: string): GuideTask | undefined =>
  [...(portfolio?.tasks ?? []), ...(portfolio?.more ?? [])].find((entry) => entry.id === id)
const words = (entry: GuideTask | undefined) => [...(entry?.steps ?? []), ...(entry?.watch ?? [])].join(' ')

// The tab values the Portfolio page takes on arrival, read as text: `?tab=` must name one of them.
const PAGE = readFileSync(path.resolve(__dirname, '../pages/PortfolioPage.tsx'), 'utf8')
const arrivals = PAGE.match(/const TAB_ARRIVALS[^=]*= \[([^\]]*)\]/)?.[1] ?? ''
const tabs = Array.from(PAGE.matchAll(/\{ value: '([a-z]+)', label: '([A-Za-z]+)' \}/g)).map((match) => ({ value: match[1], label: match[2] }))
const tabOf = (to: string | undefined) => new URL(to ?? '/', 'http://x').searchParams.get('tab')

describe('the Portfolio guide card, with holdings kept up to date', () => {
  it('keeps Record a buy, sell or split, landing on the Transactions ledger', () => {
    const ledger = portfolio?.tasks.find((entry) => entry.id === 'portfolio-transaction')
    expect(ledger?.title).toBe('Record a buy, sell or split')
    expect(ledger?.where).toBe('Portfolio → Manage → Transactions')
    expect(tabOf(ledger?.to)).toBe('transactions')
    expect(arrivals).toContain("'transactions'")
    expect(tabs).toContainEqual({ value: 'transactions', label: 'Transactions' })
    // A linked holding is no longer a ledger row: the task says where it went.
    expect(words(ledger)).toContain('**Positions**')
  })

  it('has a visible task that links a brokerage account and reads the result on Positions', () => {
    const keep = portfolio?.tasks.find((entry) => entry.id === 'portfolio-keep-up-to-date')
    expect(keep?.title).toBe('Keep a brokerage account’s holdings up to date')
    expect(keep?.where).toBe('Connections → Portfolio')
    expect(keep?.to).toBe('/connections')
    const all = words(keep)
    for (const label of [
      '**Portfolio**',
      '**New Portfolio account…**',
      '**Keep <account> up to date**',
      '**Keep as a typed row**',
      '**Shown as**',
      '**ESPP shares and award shares in two accounts**',
      '**Positions**',
      '**Review**',
      '**Not on Portfolio**',
      '**Keep the rows as typed rows**',
      '**Put back the rows from before the link**',
    ]) {
      expect(all, label).toContain(label)
    }
    // What a read writes, said honestly (spec §5.5): the brokerage's average cost, a carried cost where
    // none is reported, the ESPP lots, the vest day's close or no cost.
    expect(all).toContain('average cost')
    expect(all).toContain('carried in dollars')
    expect(all).toContain('your ESPP lots')
    expect(all).toContain('the close on the day each vests')
    expect(all).toContain('**No cost**')
    // Typed rows of the same tickers, a stand-in, asked once, paused after a restore.
    expect(all).toContain('typed rows of the same tickers')
    expect(all).toContain('stand-in')
    expect(all).toContain('nothing asks again')
    expect(all).toContain('restore')
  })

  it('has a visible task for a figure of your own, landing on the Positions tab', () => {
    const own = portfolio?.tasks.find((entry) => entry.id === 'portfolio-own-figure')
    expect(own?.title).toBe('Set a figure of your own')
    expect(own?.where).toBe('Portfolio → Manage → Positions')
    expect(tabOf(own?.to)).toBe('positions')
    expect(arrivals).toContain("'positions'")
    expect(tabs).toContainEqual({ value: 'positions', label: 'Positions' })
    const all = words(own)
    for (const label of [
      '**Edit**',
      '**Use my own figure**',
      '**Keep it after**',
      '**follow again**',
      '**Set the cost as of today**',
      '**Leave it off the page**',
      '**Put it back on the page**',
      '**Remove**',
    ]) {
      expect(all, label).toContain(label)
    }
    expect(all).toContain('until the 1st of next month')
    expect(all).toContain('dollar total')
  })

  it('folds two lesser tasks under More so the card still shows at most eight', () => {
    expect(portfolio?.tasks.length).toBeLessThanOrEqual(8)
    expect(task('portfolio-manual-price')).toBeDefined()
    expect(task('portfolio-holding-detail')).toBeDefined()
  })
})

describe('the Connections guide card names the Portfolio column', () => {
  it('says what the column does and where the task is', () => {
    expect((connections?.watch ?? []).join(' ')).toContain('The **Portfolio** column')
    expect(connections?.keywords).toContain('portfolio holdings')
    expect(connections?.searchText).toContain('Portfolio column')
  })
})
