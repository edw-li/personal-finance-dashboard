import { describe, expect, it } from 'vitest'
import { GUIDE } from './content'
import { SETTINGS_MAP_ROWS } from './content/settingsMapRows'
import type { GuideCard } from './types'

// The guide's Connections entry (2026-12-17 spec §11.7): what it does, how to add a login, what the
// marks mean and what stays manual. guideContent.test.ts fences every **label** and link; this pins
// that the entry says each of the four things, and that it is the Connections PAGE's card.
const cards: GuideCard[] = GUIDE.flatMap((chapter) => chapter.cards)
const card = cards.find((entry) => entry.id === 'page-connections')
const text = (entry: GuideCard | undefined) =>
  [
    entry?.purpose ?? '',
    ...(entry?.tasks ?? []).flatMap((task) => [task.title, ...task.steps, ...(task.watch ?? [])]),
    ...(entry?.watch ?? []),
    entry?.searchText ?? '',
  ].join(' ')

describe('the Connections guide entry', () => {
  it('is the Connections page’s card, between Calendar and Settings, and opens the page', () => {
    const pages = GUIDE.find((chapter) => chapter.id === 'pages')?.cards.map((entry) => entry.id) ?? []
    expect(pages.indexOf('page-connections')).toBe(pages.indexOf('page-calendar') + 1)
    expect(pages.indexOf('page-settings')).toBe(pages.indexOf('page-connections') + 1)
    expect(card?.to).toBe('/connections')
    expect(card?.tasks.every((task) => task.to === '/connections')).toBe(true)
    // One card, one place: nothing of it is left in Reference.
    const reference = GUIDE.find((chapter) => chapter.id === 'reference')
    expect(reference?.cards.some((entry) => /connections/.test(entry.id))).toBe(false)
  })

  it('says where the count in the sidebar comes from', () => {
    const all = text(card)
    expect(all).toContain('A count beside **Connections** in the sidebar')
    expect(all).toContain('**Needs attention**')
  })

  it('says how to add a login and what a Plaid login costs', () => {
    const all = text(card)
    expect(all).toContain('**Add a login**')
    expect(all).toContain('a Plaid login is one of ten for good')
    expect(all).toContain('Removing a Plaid login never gives its slot back.')
  })

  it('says what the marks mean and what stays typed', () => {
    expect(card?.body).toBeTruthy()
    expect(text(card)).toMatch(/Read from a linked account Estimated By rule/)
  })

  // Spending from transactions (2026-12-17 spec §13.3): the card gains a task for the Spending card,
  // and the Recording task names the second switch.
  it('has a task for the Spending card and names the spending switch', () => {
    const spending = card?.tasks.find((task) => task.id === 'connections-spending')
    expect(spending).toBeDefined()
    const words = [...(spending?.steps ?? []), ...(spending?.watch ?? [])].join(' ')
    for (const label of [
      '**Counts as spending**',
      '**How Plaid’s categories become yours**',
      '**Ask me each time**',
      '**Suggested**',
      '**Your rules**',
      '**How it compares with what you entered**',
    ]) {
      expect(words, label).toContain(label)
    }
    expect(words).toContain('neither listed nor counted until you tick it')
    // Each date is now a separate marker. The guide must pair it with the right visible switch.
    const recording = card?.tasks.find((task) => task.id === 'connections-recording')
    const balances = recording?.steps.find((step) => step.includes('**Record each month’s balances**'))
    const purchases = recording?.steps.find((step) => step.includes('**Record each month’s spending**'))
    expect(balances).toContain('on the 1st')
    expect(purchases).toContain('on the 5th')
  })

  it('is no longer described as part of Settings', () => {
    expect(SETTINGS_MAP_ROWS.some((row) => /connections/i.test(`${row.to} ${row.place}`))).toBe(false)
    const settings = cards.find((entry) => entry.id === 'page-settings-data')
    expect(settings?.purpose).not.toMatch(/account connections/i)
    expect([...(settings?.tasks ?? []), ...(settings?.more ?? [])].some((task) => /connections/.test(task.to ?? ''))).toBe(false)
  })
})
