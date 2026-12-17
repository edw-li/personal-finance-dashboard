import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// jsdom has no layout: what the transactions list's CSS guarantees is pinned as text (the house idiom,
// metersCss.test.ts). Comments out, whitespace flattened.
const CSS = readFileSync(path.join(__dirname, 'transactions.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')

/** The declarations of the first rule whose selector is exactly `selector`, inside `within`. */
function rule(selector: string, within = CSS): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|[}{]) ?${escaped} \\{([^}]*)\\}`).exec(within)
  if (match === null) throw new Error(`no rule for ${selector}`)
  return match[1]
}

const PHONE = '@media (max-width: 600px) {'
const phone = CSS.slice(CSS.indexOf(PHONE) + PHONE.length)

describe('the transactions list’s look (transactions.css)', () => {
  it('uses tokens only, so both themes hold', () => {
    expect(CSS).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(CSS).not.toMatch(/rgba?\(/)
    expect(rule('.txn-how-attention')).toContain('color: var(--warn)')
    expect(rule('.txn-meta')).toContain('color: var(--muted)')
  })

  it('marks what needs the reader by weight as well as tone', () => {
    expect(rule('.txn-how-attention')).toContain('font-weight: 600')
  })

  it('lets the description wrap and the select shrink, so nothing runs sideways', () => {
    expect(rule('.txn-what')).toContain('overflow-wrap: anywhere')
    expect(rule('.txn-what')).toContain('min-width: 0')
    expect(rule('.txn-where select')).toContain('width: 100%')
    expect(rule('.txn-where select')).toContain('min-width: 0')
    expect(rule('.txn-search')).toContain('min-width: 0')
    expect(rule('.txn-tools')).toContain('flex-wrap: wrap')
  })

  it('clips a row’s visually hidden words with the row, so hidden rows never stretch the page', () => {
    expect(rule('.txn-scroll')).toContain('position: relative')
  })

  it('gives the Where it goes column room for a whole category name on a desk', () => {
    expect(rule('.txn-where')).toContain('min-width: min(14rem, 30vw)')
    expect(rule('.txn-where', phone)).toContain('min-width: 7rem')
  })

  it('keeps the amount and the date on one line each', () => {
    expect(rule('.txn-amount')).toContain('white-space: nowrap')
    expect(rule('.txn-date')).toContain('white-space: nowrap')
  })

  it('folds the date into the quiet line on a phone', () => {
    expect(CSS).toContain(PHONE)
    expect(rule('.txn-date-inline')).toContain('display: none')
    expect(rule('.txn-table .txn-date', phone)).toContain('display: none')
    expect(rule('.txn-date-inline', phone)).toContain('display: inline')
  })
})
