import { describe, expect, it } from 'vitest'
import { GUIDE } from './content'
import type { GuideCard } from './types'

// The ESPP policy rules in the guide's words (2026-12-06 spec §11): the first qualifying day, the
// first trading day, the price reset watch, the 1–25% range, the withdrawal deadline, and the
// purchase cost against the tax basis. guideContent.test.ts already holds every label and link to
// the UI; this pins the words, the new task's place and the glossary terms.
const cards: GuideCard[] = GUIDE.flatMap((chapter) => chapter.cards)
const espp = cards.find((card) => card.id === 'page-espp')
const glossary = cards.find((card) => card.id === 'ref-glossary')

/** Every line the ESPP card can show: task titles, steps and watch lines, visible and folded,
 *  and the card's own watch lines. */
const esppText = (): string =>
  [
    ...[...(espp?.tasks ?? []), ...(espp?.more ?? [])].flatMap((task) => [task.title, ...task.steps, ...(task.watch ?? [])]),
    ...(espp?.watch ?? []),
  ].join('\n')

describe('the ESPP guide card (2026-12-06 spec §11)', () => {
  it('names the policy rules', () => {
    const text = esppText()
    for (const phrase of [
      'first qualifying day',
      'first trading day',
      '**Add reset offering**',
      '**Assume a price reset**',
      '1–25%',
      '10 days before a purchase',
      '**Purchase cost**',
      'Form 8949',
    ]) {
      expect(text, phrase).toContain(phrase)
    }
  })

  it('no longer keys an offering on the enrollment date or a close before it', () => {
    const text = esppText()
    expect(text).not.toContain('the enrollment date')
    expect(text).not.toContain('on or before it')
  })

  it('never promises a filled-in qualifying date: a new lot leaves it to the server', () => {
    const lotAdd = espp?.tasks.find((task) => task.id === 'espp-lot-add')
    const lines = [...(lotAdd?.steps ?? []), ...(lotAdd?.watch ?? [])].join('\n')
    expect(lines).toContain('Leave **Qualifying date** blank on a new lot')
    expect(lines).not.toMatch(/fills[^.]*\*\*Qualifying date\*\*/)
  })

  it('adds the reset watch before the plan settings — eight visible tasks, the cap', () => {
    expect(espp?.tasks.map((task) => task.id)).toEqual([
      'espp-offering-add',
      'espp-close-chip',
      'espp-lot-add',
      'espp-lot-sold',
      'espp-model-sale',
      'espp-purchase-model',
      'espp-reset-watch',
      'espp-plan-settings',
    ])
  })
})

describe('the glossary’s ESPP policy terms (2026-12-06 spec §11)', () => {
  it('puts the six terms right before the qualifying date', () => {
    const titles = (glossary?.definitions ?? []).map((definition) => definition.title)
    const at = titles.indexOf('Qualifying date · bargain element')
    expect(at).toBeGreaterThanOrEqual(6)
    expect(titles.slice(at - 6, at)).toEqual([
      'First qualifying day',
      'Grant date (ESPP)',
      'Price reset',
      'Open enrollment',
      'Form 3922',
      'Form 8949 adjustment',
    ])
  })
})
