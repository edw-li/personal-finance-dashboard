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
    expect(taxes?.more?.[0]?.id).toBe('taxes-whatif-apply')
    expect(taxes?.purpose).toContain('a filing-status comparison')
    // A create copies Single's tables and deductions & credits, nothing more.
    expect(lines('taxes-year-create')).toContain('the copied Single tables and deductions & credits')
  })

  it('walks the comparison, its doors, the separate-return setup and the recommendation', () => {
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
      'while it’s empty, press **Clone from <year> single tables**',
      'the published separate figures, about half the joint ones',
      'federal 37%, capital gains 20%, Medicare 0.9% (its 2.35% row)',
      'The rest match Single, deductions & credits included',
      'confirm a separate filing with a tax preparer',
    ]) {
      expect(text, phrase).toContain(phrase)
    }
    // A published separate figure is not always half the joint one (capital gains' has sat just
    // under it), and Medicare's 0.9% surtax has no row of its own: it lives in the 2.35% row.
    expect(text).not.toContain('half the joint figure')
  })

  it('reads the comparison’s steps in the order the work is done', () => {
    // An ordered list: open it, add what a column lacks, set up the separate returns, and only
    // then read the recommendation and act on it.
    const steps = task('taxes-filing-compare')?.steps ?? []
    const at = (phrase: string) => steps.findIndex((step) => step.includes(phrase))
    const order = [
      'Open **Filing status**',
      'Add whatever a column says it is missing',
      '**Clone from <year> single tables**',
      'federal 37%, capital gains 20%, Medicare 0.9%',
      'Read the recommendation',
      '**Change <year> to <status>**',
    ].map(at)
    expect(order).not.toContain(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(at('**Clone from <year> single tables**')).toBe(at('Add whatever a column says it is missing') + 1)
  })

  it('points the status task at the comparison first, and keeps the Change… door', () => {
    expect(task('taxes-filing-status')?.to).toBe('/taxes?section=filing')
    const text = lines('taxes-filing-status')
    expect(text).toContain('Compare first')
    expect(text).toContain('**Change…**')
    expect(text).toContain('its deductions & credits before the total is right')
    expect(text).toContain('greyed out in the dialog')
    // The unmodeled community-income split moves the federal separate returns as much as the state.
    expect(text).toContain('treat its figures, federal and state, as unreliable')
    expect(text).not.toContain('state figures')
  })

  it('says each status tab holds its deductions & credits, and what a clone brings along', () => {
    expect(lines('taxes-tables')).toContain('deductions & credits')
    expect(task('taxes-tables')?.keywords).toContain('standard deduction')
    expect(lines('taxes-tables-clone')).toContain('normally twice Single’s')
  })

  it('makes the tax-season routine compare before it sets the status, once the tables and inputs are in', () => {
    // Single's tables come before the married clone that copies them, the primary's per-worker
    // tables included (the Single tab offers no one else; a spouse's own table follows the joint
    // clone, inside season-clone). The comparison prices the year from its tables and inputs, so
    // it follows them.
    expect(card('routine-tax-season')?.tasks.map((t) => t.id)).toEqual([
      'season-new-year',
      'season-tables',
      'season-per-person',
      'season-clone',
      'season-inputs',
      'season-status',
      'season-limits',
      'season-owe',
    ])
    const status = task('season-status')
    expect(status?.title).toBe('Compare filing statuses, then set the year’s status')
    expect(status?.to).toBe('/taxes?section=filing')
    expect(status?.steps[0]).toContain('with the tables and inputs in')
    expect(lines('season-status')).not.toMatch(/\bbelow\b/)
    expect(lines('season-status')).not.toContain('Every year starts Single')
    // A year's starting status is born with the year, so the line saying so sits there.
    expect(lines('season-new-year')).toContain('A year you create starts as Married filing jointly')
    expect(lines('season-status')).not.toContain('A year you create')
    expect(lines('season-new-year')).toContain('The Single tables and their deductions & credits arrive as copies')
    expect(lines('season-clone')).toContain('twice Single’s')
    expect(lines('season-clone')).toContain('federal 37%, capital gains 20%, Medicare 0.9%')
    expect(lines('season-tables')).toContain('last year’s figure for the same status')
    expect(lines('season-inputs')).not.toContain('last year’s figure')
  })

  it('has the tax-season routine refresh Single, clone both married tabs, then set the separate thresholds', () => {
    // The clone copies the Single tab, so its tables are refreshed there first — and an
    // unmarried year's own status is Single anyway.
    expect(task('season-tables')?.steps[0]).toContain('on the Single tab — a married year’s clone copies it')
    // The Single tab offers a per-worker table for the primary alone, and the clone carries it.
    expect(task('season-per-person')?.steps[0]).toContain(
      'on the Single tab, **Add a table for <person>** under Social Security or Disability — a married year’s clone copies it',
    )
    // One married tab at a time, joint first: opening another tab clears the clone's badges.
    const steps = task('season-clone')?.steps ?? []
    const at = (phrase: string) => steps.findIndex((step) => step.includes(phrase))
    const joint = steps[at('**Clone from <year> single tables**')]
    expect(joint).toContain('on the empty Married filing jointly tab')
    expect(joint).toContain('then edit the tables it badges “review thresholds”')
    // Cloning only the year's own tab left the separate column without tables, and a comparison
    // missing a column cannot recommend — so the separate tab follows, once the joint one is done.
    const separate = steps[at('Married filing separately')]
    expect(separate).toContain('Then clone and review the empty Married filing separately tab the same way')
    expect(separate).toContain('the badges go when another tab opens, so finish each tab before the next')
    // Payroll tables are read from the year's own status, so a spouse's goes on the joint tab —
    // after its clone, which a table saved there first blocks.
    const spouse = steps[at('A spouse on a different plan')]
    expect(spouse).toContain('**Add a table for <person>** on the Married filing jointly tab after its clone')
    expect(spouse).toContain('saved before it, a table blocks the clone')
    const order = [
      '**Clone from <year> single tables**',
      'A spouse on a different plan',
      'Married filing separately',
      'federal 37%, capital gains 20%, Medicare 0.9%',
    ].map(at)
    expect(order).not.toContain(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    const text = lines('season-clone')
    expect(text).toContain('Medicare 0.9% (its 2.35% row)')
    expect(text).toContain('the published separate figure, about half the joint one')
    expect(text).not.toContain('half the joint figure')
  })

  it('warns the page tasks about a spouse’s table, a table saved before a clone and the way past it, and the badges a status tab switch clears', () => {
    // The same traps the routine steps around, for a reader who comes in through the Taxes card.
    const perPerson = lines('taxes-per-person-table')
    // The status TABS cover the primary alone — a year filed separately still has two returns.
    expect(perPerson).toContain(
      'The Single and Married filing separately tabs cover the primary alone, so only the Married filing jointly tab offers a table for a spouse',
    )
    expect(perPerson).not.toContain('separate returns cover the primary alone')
    expect(perPerson).toContain('a table saved before it blocks the clone')
    const clone = lines('taxes-tables-clone')
    // A status tab, not a page view: the views keep the editor, and its badges, mounted.
    expect(clone).toContain('Opening another status tab clears the badges')
    expect(clone).toContain('A per-person table saved on the tab before the clone blocks it')
    expect(clone).toContain('**Remove — use the default**, then clone')
  })

  it('names the import’s reach: the taxes inputs, and the Single brackets and deductions & credits', () => {
    // The importer writes no married table, so "Single" qualifies the brackets as well.
    expect(lines('import-workbook')).toContain(
      'taxes inputs, and the Single brackets and deductions & credits, edited here for sheet-covered years are reset to the sheet',
    )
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
