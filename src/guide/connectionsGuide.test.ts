import { describe, expect, it } from 'vitest'
import { GUIDE } from './content'
import { SETTINGS_MAP_ROWS } from './content/settingsMapRows'
import type { GuideCard } from './types'

// The guide's Account connections entry (2026-12-17 spec §11.7): what it does, how to add a login,
// what the marks mean and what stays manual. guideContent.test.ts fences every **label** and link;
// this pins that the entry says each of the four things.
const cards: GuideCard[] = GUIDE.flatMap((chapter) => chapter.cards)
const card = cards.find((entry) => entry.id === 'ref-account-connections')
const text = (entry: GuideCard | undefined) =>
  [
    entry?.purpose ?? '',
    ...(entry?.tasks ?? []).flatMap((task) => [task.title, ...task.steps, ...(task.watch ?? [])]),
    ...(entry?.watch ?? []),
    entry?.searchText ?? '',
  ].join(' ')

describe('the Account connections guide entry', () => {
  it('lives in Reference and opens the card', () => {
    const reference = GUIDE.find((chapter) => chapter.id === 'reference')
    expect(reference?.cards.some((entry) => entry.id === 'ref-account-connections')).toBe(true)
    expect(card?.tasks.every((task) => task.to === '/settings?section=integrations#connections')).toBe(true)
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

  it('is on the Settings map and pointed to from the Settings card', () => {
    expect(SETTINGS_MAP_ROWS.some((row) => row.to === '/settings?section=integrations#connections')).toBe(true)
    const settings = cards.find((entry) => entry.id === 'page-settings-data')
    expect(settings?.more?.some((task) => task.id === 'account-connections-pointer')).toBe(true)
  })
})
