import { describe, expect, it } from 'vitest'
import { GUIDE } from './content'
import type { GuideCard, GuideTask } from './types'

// The filing-status comparison in the guide's words (2026-12-07 filing-status spec §14): the new
// task's place on the Taxes card, the status task pointing at the comparison first, each status
// tab's deductions & credits, the separate-return setup, and the marriage date's new reach.
// guideContent.test.ts already fences every label and link against the UI; this pins the words.
const cards: GuideCard[] = GUIDE.flatMap((chapter) => chapter.cards)
const card = (id: string) => cards.find((c) => c.id === id)
const task = (id: string): GuideTask | undefined =>
  cards.flatMap((c) => [...c.tasks, ...(c.more ?? [])]).find((t) => t.id === id)
/** A task's steps and watch lines, one per line. */
const lines = (id: string) => {
  const found = task(id)
  return [...(found?.steps ?? []), ...(found?.watch ?? [])].join('\n')
}

describe('the filing-status comparison in the guide (2026-12-07 filing-status spec §14)', () => {
  it('puts Compare filing statuses second on the Taxes card, and folds the what-if Apply under More', () => {
    const taxes = card('page-taxes')
    expect(taxes?.tasks.map((t) => t.id)).toEqual([
      'taxes-year-create',
      'taxes-filing-compare',
      'taxes-filing-status',
      'taxes-tables',
      'taxes-inputs',
      'taxes-will-i-owe',
      'taxes-whatif-sale',
      'taxes-whatif-override',
    ])
    expect(taxes?.more?.[0].id).toBe('taxes-whatif-apply')
    expect(taxes?.purpose).toContain('a filing-status comparison')
    // A create copies Single's tables and deductions & credits, nothing more.
    expect(lines('taxes-year-create')).toContain('the copied Single tables and deductions & credits')
  })

  it('walks the comparison, its doors, the recommendation and the separate-return setup', () => {
    const compare = task('taxes-filing-compare')
    expect(compare?.title).toBe('Compare filing statuses')
    expect(compare?.where).toBe('Taxes → Filing status')
    expect(compare?.to).toBe('/taxes?section=filing')
    expect(compare?.keywords).toEqual(['married', 'joint', 'separate', 'mfj', 'mfs', 'compare', 'which status'])
    const text = lines('taxes-filing-compare')
    for (const phrase of [
      'Open **Filing status**',
      'its door opens that status’ tab in Tax tables',
      'an exact tie going to jointly',
      '**Change <year> to <status>**',
      '**Clone from <year> single tables**',
      'federal 37%, capital gains 20%, Medicare 0.9%',
      'confirm a separate filing with a tax preparer',
    ]) {
      expect(text, phrase).toContain(phrase)
    }
  })

  it('points the status task at the comparison first, and keeps the Change… door', () => {
    expect(task('taxes-filing-status')?.to).toBe('/taxes?section=filing')
    const text = lines('taxes-filing-status')
    expect(text).toContain('Compare first')
    expect(text).toContain('**Change…**')
    expect(text).toContain('its deductions & credits before the total is right')
    expect(text).toContain('greyed out in the dialog')
  })

  it('says each status tab holds its deductions & credits, and what a clone brings along', () => {
    expect(lines('taxes-tables')).toContain('deductions & credits')
    expect(task('taxes-tables')?.keywords).toContain('standard deduction')
    expect(lines('taxes-tables-clone')).toContain('normally twice Single’s')
  })

  it('makes the tax-season routine compare before it sets the status', () => {
    const status = task('season-status')
    expect(status?.title).toBe('Compare filing statuses, then set the year’s status')
    expect(status?.to).toBe('/taxes?section=filing')
    expect(lines('season-status')).not.toContain('Every year starts Single')
    expect(lines('season-new-year')).toContain('The Single tables and their deductions & credits arrive as copies')
    expect(lines('season-clone')).toContain('twice Single’s')
    expect(lines('season-clone')).toContain('federal 37%, capital gains 20%, Medicare 0.9%')
    expect(lines('season-tables')).toContain('last year’s figure for the same status')
    expect(lines('season-inputs')).not.toContain('last year’s figure')
  })

  it('gives the marriage date its new reach', () => {
    expect(lines('setup-household')).toContain('decides which filing statuses each tax year can use')
    expect(lines('setup-household')).not.toContain('nothing else')
    expect(lines('household-marriage-date')).toContain('decides which filing statuses each tax year can use')
  })

  it('calls them tax tables: brackets plus each status’ deductions and credits', () => {
    expect(lines('prepare-income')).toContain('published tax tables (brackets plus each status’ deductions and credits)')
    expect(card('ref-data-sources')?.searchText).toContain(
      'tax tables (brackets plus each status’ deductions and credits)',
    )
  })
})
