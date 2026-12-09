import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FEED_SKELETON } from '../skeletonMetrics'
import {
  filingScenario,
  jointWins,
  missingFigures,
  missingTables,
  noDateMarried,
  noDateSingle,
  separateWins,
  tiedComparison,
  unmarriedByDate,
} from '../../testing/filingFixtures'
import type { ComparisonReturn, FilingComparison } from '../../types/api'
import FilingStatusPanel, { type FilingStatusPanelProps } from './FilingStatusPanel'
import { SEPARATE_CAUTION, STANDING_NOTES } from './filingComparison'

afterEach(cleanup)

type ChangeStatus = FilingStatusPanelProps['onChangeStatus']

function props(): Omit<FilingStatusPanelProps, 'comparison'> {
  return {
    busy: false,
    error: null,
    onRetry: vi.fn(),
    onChangeStatus: vi.fn<ChangeStatus>().mockResolvedValue(true),
    changing: false,
    locked: false,
    onOpenTables: vi.fn(),
  }
}

// The panel renders a <Link> (the Settings door), so every render goes through a router.
function renderPanel(comparison: FilingComparison | null, over: Partial<FilingStatusPanelProps> = {}) {
  const base: FilingStatusPanelProps = { ...props(), comparison, ...over }
  const view = render(
    <MemoryRouter>
      <FilingStatusPanel {...base} />
    </MemoryRouter>,
  )
  return {
    ...base,
    rerenderWith: (more: Partial<FilingStatusPanelProps>) =>
      view.rerender(
        <MemoryRouter>
          <FilingStatusPanel {...base} {...more} />
        </MemoryRouter>,
      ),
  }
}

// A promise the test settles by hand: the only way to hold a status change in flight.
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const tile = (label: string): HTMLElement => {
  const found = Array.from(document.querySelectorAll<HTMLElement>('.stat-tile')).find(
    (el) => el.querySelector('.stat-label-text')?.textContent === label,
  )
  if (found === undefined) throw new Error(`no tile labelled ${label}`)
  return found
}
const tileValue = (label: string) => tile(label).querySelector('.stat-value-figure')?.textContent
const tileDelta = (label: string) => tile(label).querySelector('.stat-delta')?.textContent
const tileBadge = (label: string) => tile(label).querySelector('.stat-badge')?.textContent ?? null

const headerTexts = (table: Element) =>
  Array.from(table.querySelectorAll('thead tr')).map((tr) =>
    Array.from(tr.querySelectorAll('th')).map((th) => th.textContent),
  )
// Each body row is headed by its label — a <th scope="row">, which a screen reader announces with
// every cell of the row — and the figures are the row's cells.
const rowLabels = (table: Element) =>
  Array.from(table.querySelectorAll('tbody tr')).map((tr) => tr.querySelector('th[scope="row"]')?.textContent)
const row = (table: Element, label: string) => {
  const found = Array.from(table.querySelectorAll('tbody tr')).find(
    (tr) => tr.querySelector('th[scope="row"]')?.textContent === label,
  )
  if (found === undefined) throw new Error(`no row ${label}`)
  return Array.from(found.querySelectorAll('td')).map((td) => td.textContent)
}
const mainTable = (year: number) =>
  screen.getByRole('table', { name: `Total tax for ${year} under each filing status` })
const returnsTable = (): Element => {
  const table = document.querySelector('details.filing-returns table')
  if (table === null) throw new Error('no per-return table')
  return table
}

describe('FilingStatusPanel (2026-12-07 filing-status spec §12)', () => {
  it('recommends filing jointly: headline, tiles, the breakdown and the standing notes', () => {
    renderPanel(jointWins(2024))

    expect(screen.getByText('File jointly for 2024: $1,250.00 less than filing separately.')).toBeTruthy()
    // The year already follows the recommendation: nothing to change.
    expect(screen.queryByRole('button', { name: /^Change 2024 to/ })).toBeNull()

    expect(tileValue('Married filing jointly')).toBe('$60,000.00')
    expect(tileDelta('Married filing jointly')).toBe('Your 2024 status')
    expect(tileBadge('Married filing jointly')).toBe('Recommended')
    expect(tileDelta('Married filing separately')).toBe('+$1,250 vs. recommended')
    expect(tileBadge('Married filing separately')).toBeNull()
    const reference = tile('If unmarried')
    expect(reference.querySelector('.stat-value-unit')?.textContent?.trim()).toBe(
      'Two Single returns · not an option for 2024',
    )
    expect(reference.parentElement?.className).toBe('stat-tile-slot filing-reference')

    const table = mainTable(2024)
    expect(headerTexts(table)).toEqual([
      ['Tax', 'Married filing jointly Recommended', 'Married filing separately', 'If unmarried'],
    ])
    expect(rowLabels(table)).toEqual([
      'Federal income tax',
      'Capital gains tax',
      'Net investment income tax',
      'State income tax',
      'Medicare',
      'Social Security',
      'State disability (SDI)',
      'Total',
      'Difference',
      'Deduction',
    ])
    expect(row(table, 'Federal income tax')).toEqual(['$31,000.00', '$32,000.00', '$32,200.00'])
    expect(row(table, 'Total')).toEqual(['$60,000.00', '$61,250.00', '$61,550.00'])
    expect(row(table, 'Difference')).toEqual(['$0.00', '+$1,250.00', '+$1,550.00'])
    expect(row(table, 'Deduction')).toEqual(['Standard', 'Both standard', 'Each return’s better one'])

    for (const note of STANDING_NOTES) expect(screen.getByText(note).className).toBe('drill-hint')
  })

  it('splits each column into its returns under "Show each return"', () => {
    renderPanel(jointWins(2024))

    expect(document.querySelector('details.filing-returns .disclosure-summary')?.textContent).toBe(
      'Show each return',
    )
    const table = returnsTable()
    expect(table.querySelector('caption')?.textContent).toBe('Each return behind the 2024 comparison')
    expect(headerTexts(table)).toEqual([
      ['Tax', 'Married filing jointly', 'Married filing separately', 'If unmarried'],
      ['Joint return', 'Alex', 'Sam', 'Alex', 'Sam'],
    ])
    expect(
      Array.from(table.querySelectorAll('thead tr:first-child th')).map((th) => th.getAttribute('colspan')),
    ).toEqual([null, '1', '2', '2'])
    expect(row(table, 'Total')).toEqual(['$60,000.00', '$36,250.00', '$25,000.00', '$36,400.00', '$25,150.00'])
    expect(row(table, 'AGI')).toEqual([
      '$290,000.00',
      '$180,000.00',
      '$110,000.00',
      '$180,000.00',
      '$110,000.00',
    ])
    expect(row(table, 'Deduction')).toEqual([
      'Standard · $30,000.00',
      'Standard · $15,000.00',
      'Standard · $15,000.00',
      'Standard · $15,000.00',
      'Standard · $15,000.00',
    ])
  })

  it('heads every body row with its label, and makes each table a named stop the keyboard can scroll', () => {
    renderPanel(jointWins(2024))
    const main = screen.getByRole('region', { name: 'Total tax for 2024 under each filing status' })
    const each = document.querySelector('details.filing-returns .filing-table-scroll') as HTMLElement
    expect(each.getAttribute('role')).toBe('region')
    expect(each.getAttribute('aria-label')).toBe('Each return behind the 2024 comparison')
    for (const box of [main, each]) {
      expect(box.className).toBe('filing-table-scroll')
      expect(box.tabIndex).toBe(0)
      const rows = Array.from(box.querySelectorAll('tbody tr'))
      expect(rows.length).toBeGreaterThan(0)
      for (const tr of rows) {
        expect(tr.firstElementChild?.tagName).toBe('TH')
        expect(tr.firstElementChild?.getAttribute('scope')).toBe('row')
        expect(tr.querySelectorAll('th')).toHaveLength(1)
      }
    }
    expect(within(main).getByRole('rowheader', { name: 'Total' })).toBeTruthy()
    expect(within(each).getByRole('rowheader', { name: 'AGI' })).toBeTruthy()
  })

  it('has no per-return split when every column is one return', () => {
    renderPanel(unmarriedByDate(2024))
    expect(document.querySelector('details.filing-returns')).toBeNull()
  })

  it('recommends filing separately with the caution, and its Change button calls the page', async () => {
    const view = renderPanel(separateWins(2024))

    expect(screen.getByText('File separately for 2024: $1,250.00 less than filing jointly.')).toBeTruthy()
    expect(screen.getByText(SEPARATE_CAUTION).className).toBe('filing-headline-caution')
    expect(tileBadge('Married filing separately')).toBe('Recommended')
    expect(tileDelta('Married filing jointly')).toBe('+$1,250 vs. recommended · Your 2024 status')

    const change = screen.getByRole('button', { name: 'Change 2024 to Married filing separately' })
    fireEvent.click(change)
    expect(view.onChangeStatus).toHaveBeenCalledWith('married_separate', change)
    // The page's promise settles: the button lets go of its own press.
    await act(async () => {})
  })

  it('spins only for its own press, and goes quiet while the page is busy', async () => {
    const view = renderPanel(separateWins(2024), { changing: true, locked: true })
    const change = () => screen.getByRole('button', { name: 'Change 2024 to Married filing separately' })
    // A change the scope row's dialog started: quiet, but no spinner on this button.
    expect(change().getAttribute('aria-busy')).toBeNull()
    expect(change().getAttribute('aria-disabled')).toBe('true')

    const pending = deferred<boolean>()
    const onChangeStatus = vi.fn<ChangeStatus>().mockReturnValue(pending.promise)
    view.rerenderWith({ onChangeStatus, changing: false, locked: false })
    fireEvent.click(change())
    view.rerenderWith({ onChangeStatus, changing: true, locked: true })
    expect(change().getAttribute('aria-busy')).toBe('true')

    await act(async () => pending.resolve(true))
    // Settled: the spinner goes even while the page still reports a change in flight.
    await waitFor(() => expect(change().getAttribute('aria-busy')).toBeNull())
  })

  it('goes quiet while the comparison it reads is being asked again', () => {
    const view = renderPanel(separateWins(2024), { busy: true })
    const change = screen.getByRole('button', { name: 'Change 2024 to Married filing separately' })
    expect(change.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(change)
    expect(view.onChangeStatus).not.toHaveBeenCalled()
  })

  it('lets go of its press, without an unhandled rejection, when the page’s change rejects', async () => {
    const onChangeStatus = vi.fn<ChangeStatus>().mockRejectedValue(new Error('offline'))
    renderPanel(separateWins(2024), { onChangeStatus, changing: true })
    const change = screen.getByRole('button', { name: 'Change 2024 to Married filing separately' })
    fireEvent.click(change)
    expect(change.getAttribute('aria-busy')).toBe('true')
    await waitFor(() => expect(change.getAttribute('aria-busy')).toBeNull())
  })

  it('sends an exact tie to filing jointly', () => {
    renderPanel(tiedComparison(2024))
    expect(screen.getByText('Filing jointly and separately cost the same for 2024, so file jointly.')).toBeTruthy()
    expect(tileDelta('Married filing separately')).toBe('Same as Married filing jointly')
    expect(row(mainTable(2024), 'Difference')).toEqual(['$0.00', '$0.00', '+$1,550.00'])
  })

  it('prices a column missing its deductions & credits, and opens that status’ tables', () => {
    const view = renderPanel(missingFigures(2024))

    const line = screen.getByText(
      'To compare, add the deductions & credits for Married filing separately in Tax tables.',
    )
    expect(tileValue('Married filing separately')).toBe('$61,250.00')
    expect(tileDelta('Married filing separately')).toBe('Missing deductions & credits')
    expect(tile('Married filing separately').querySelector('.stat-delta')?.className).toContain('stat-delta-warn')
    // No recommendation: no badge anywhere, no differences, nothing to change to.
    expect(document.querySelectorAll('.stat-badge')).toHaveLength(0)
    expect(row(mainTable(2024), 'Difference')).toEqual(['—', '—', '—'])
    expect(screen.queryByRole('button', { name: /^Change 2024 to/ })).toBeNull()

    fireEvent.click(within(line).getByRole('button', { name: 'Open Married filing separately tables' }))
    expect(view.onOpenTables).toHaveBeenCalledWith('married_separate')
  })

  it('reads a column missing tables as a dash, and leaves it out of the per-return split', () => {
    renderPanel(missingTables(2024))

    expect(
      screen.getByText('To compare, add the Federal and State tables for Married filing separately in Tax tables.'),
    ).toBeTruthy()
    expect(tileValue('Married filing separately')).toBe('—')
    expect(tileDelta('Married filing separately')).toBe('Missing tables')
    const table = mainTable(2024)
    expect(row(table, 'Federal income tax')[1]).toBe('—')
    expect(row(table, 'Total')[1]).toBe('—')
    expect(row(table, 'Deduction')[1]).toBe('—')
    expect(headerTexts(returnsTable())[0]).toEqual(['Tax', 'Married filing jointly', 'If unmarried'])
  })

  it('gives a year before the marriage date its one Single column', () => {
    renderPanel(unmarriedByDate(2024))

    expect(screen.getByText('You weren’t married on Dec 31, 2024, so Single is your only filing status.')).toBeTruthy()
    expect(Array.from(document.querySelectorAll('.stat-label-text')).map((el) => el.textContent)).toEqual(['Single'])
    expect(tileValue('Single')).toBe('$36,250.00')
    expect(tileDelta('Single')).toBe('Your 2024 status')
    expect(tileBadge('Single')).toBeNull()
    expect(headerTexts(mainTable(2024))).toEqual([['Tax', 'Single']])
    // The standing notes are about separate returns, which this year has no column for.
    expect(screen.queryByText(STANDING_NOTES[0])).toBeNull()
    expect(screen.queryByRole('link', { name: 'Open Settings → Household' })).toBeNull()
  })

  it('asks a Single year with no marriage date for one, with a door to Settings', () => {
    renderPanel(noDateSingle(2024))

    const line = screen.getByText(
      /^Married on or before Dec 31, 2024\? Set your marriage date in Settings to compare filing jointly and separately\.$/,
    )
    expect(line.className).toBe('filing-headline-line')
    expect(within(line).getByRole('link', { name: 'Open Settings → Household' }).getAttribute('href')).toBe(
      '/settings?section=household#household',
    )
  })

  it('compares a married year with no marriage date, with a muted aside', () => {
    renderPanel(noDateMarried(2024))

    expect(screen.getByText('File jointly for 2024: $1,250.00 less than filing separately.')).toBeTruthy()
    const aside = screen.getByText('Set your marriage date in Settings to confirm which statuses 2024 allows.')
    expect(aside.className).toBe('drill-hint')
    expect(within(aside).getByRole('link', { name: 'Open Settings → Household' }).getAttribute('href')).toBe(
      '/settings?section=household#household',
    )
  })

  it('explains a missing payroll table, names scenario notes, and gives the reference its door', () => {
    const base = jointWins(2024, { payroll_tables_missing: ['disability'] })
    const [joint, separate] = base.scenarios
    const comparison: FilingComparison = {
      ...base,
      scenarios: [
        joint,
        { ...separate, notes: ['Capital loss limited to $1,500 on Alex’s separate return.'] },
        filingScenario('single', {
          role: 'reference',
          tables_missing: ['federal'],
          computable: false,
          comparable: false,
        }),
      ],
    }
    const view = renderPanel(comparison)

    const payroll = screen.getByText(
      'No default Disability table for 2024 (Married filing jointly): every column counts it as $0 for anyone without a table of their own, so each total is low by the same amount and the differences hold.',
    )
    fireEvent.click(within(payroll).getByRole('button', { name: 'Open Married filing jointly tables' }))
    expect(view.onOpenTables).toHaveBeenLastCalledWith('married_joint')

    expect(
      screen.getByText('Married filing separately: Capital loss limited to $1,500 on Alex’s separate return.'),
    ).toBeTruthy()

    const door = screen.getByText('For the If unmarried column, add the Federal table for Single in Tax tables.')
    fireEvent.click(within(door).getByRole('button', { name: 'Open Single tables' }))
    expect(view.onOpenTables).toHaveBeenLastCalledWith('single')
  })

  it('words a stored status it does not know as itself, and offers no door to it', async () => {
    const base = noDateSingle(2024)
    const view = renderPanel({
      ...base,
      filing_status: 'head_of_household',
      payroll_tables_missing: ['social_security', 'disability'],
      scenarios: base.scenarios.map((s) => ({ ...s, is_current: false })),
    })
    expect(
      screen.getByText(
        'No default Social Security and Disability tables for 2024 (head_of_household): every column counts them as $0 for anyone without a table of their own, so each total is low by the same amount and the differences hold.',
      ),
    ).toBeTruthy()
    expect(document.body.textContent).not.toContain('undefined')
    expect(screen.queryByRole('button', { name: /^Open .* tables$/ })).toBeNull()
    const change = screen.getByRole('button', { name: 'Change 2024 to Single' })
    fireEvent.click(change)
    expect(view.onChangeStatus).toHaveBeenCalledWith('single', change)
    await act(async () => {})
  })

  it('shows the engine’s warnings once each, muted, named by the columns that raised them', () => {
    const c = jointWins(2024)
    const spouse = 'missing inputs defaulted to 0: hsa_contributions'
    c.scenarios[1] = { ...c.scenarios[1], warnings: [spouse] }
    c.scenarios[2] = { ...c.scenarios[2], warnings: [spouse] }
    renderPanel(c)
    const line = screen.getByText(`Married filing separately and If unmarried: ${spouse}`)
    expect(line.closest('.tax-warnings')?.className).toBe('tax-warnings')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps the unmarried headline when the one Single column cannot compute (wire 3)', () => {
    const base = unmarriedByDate(2024)
    const view = renderPanel({
      ...base,
      scenarios: [
        {
          ...base.scenarios[0],
          tables_missing: ['medicare'],
          computable: false,
          comparable: false,
          total_tax: null,
          difference: null,
          lines: null,
          returns: [],
        },
      ],
    })
    expect(screen.getByText('You weren’t married on Dec 31, 2024, so Single is your only filing status.')).toBeTruthy()
    expect(tileValue('Single')).toBe('—')
    expect(tileDelta('Single')).toBe('Missing tables · Your 2024 status')
    const table = mainTable(2024)
    for (const label of ['Federal income tax', 'Total', 'Difference', 'Deduction']) expect(row(table, label)).toEqual(['—'])
    expect(document.querySelector('section.card')?.textContent).not.toMatch(/null|NaN|undefined|\$0\.00/)
    const door = screen.getByText('Add the Medicare table for Single in Tax tables.')
    fireEvent.click(within(door).getByRole('button', { name: 'Open Single tables' }))
    expect(view.onOpenTables).toHaveBeenCalledWith('single')
  })

  it('offers a married year still filed Single the recommended status (wire 4)', async () => {
    const base = jointWins(2024, { filing_status: 'single' })
    const view = renderPanel({ ...base, scenarios: base.scenarios.map((s) => ({ ...s, is_current: s.role === 'reference' })) })
    expect(tileDelta('If unmarried')).toBe('+$1,550 vs. recommended · Your 2024 status')
    expect(tileDelta('Married filing jointly')).toBe('')
    const change = screen.getByRole('button', { name: 'Change 2024 to Married filing jointly' })
    fireEvent.click(change)
    expect(view.onChangeStatus).toHaveBeenCalledWith('married_joint', change)
    await act(async () => {})
  })

  it('offers Single to an unmarried year filed jointly, with no column its own (wire 4)', async () => {
    const base = unmarriedByDate(2024)
    const view = renderPanel({ ...base, filing_status: 'married_joint', scenarios: base.scenarios.map((s) => ({ ...s, is_current: false })) })
    expect(tileDelta('Single')).toBe('')
    const change = screen.getByRole('button', { name: 'Change 2024 to Single' })
    fireEvent.click(change)
    expect(view.onChangeStatus).toHaveBeenCalledWith('single', change)
    await act(async () => {})
  })

  it('reads each column’s Total from the server, never re-adding its lines (wire 11)', () => {
    const c = jointWins(2024)
    c.scenarios[0] = { ...c.scenarios[0], total_tax: '60000.01' }
    renderPanel(c)
    expect(row(mainTable(2024), 'Total')[0]).toBe('$60,000.01')
    expect(tileValue('Married filing jointly')).toBe('$60,000.01')
  })

  it('splits a roster of three into three returns per separate column, a negative AGI signed', () => {
    const c = jointWins(2024)
    const jordan = (r: ComparisonReturn): ComparisonReturn => ({ ...r, person_id: 3, name: 'Jordan', agi: '-1500.00' })
    c.scenarios[1] = { ...c.scenarios[1], returns: [...c.scenarios[1].returns, jordan(c.scenarios[1].returns[1])] }
    c.scenarios[2] = { ...c.scenarios[2], returns: [...c.scenarios[2].returns, jordan(c.scenarios[2].returns[1])] }
    renderPanel(c)
    const table = returnsTable()
    expect(headerTexts(table)).toEqual([
      ['Tax', 'Married filing jointly', 'Married filing separately', 'If unmarried'],
      ['Joint return', 'Alex', 'Sam', 'Jordan', 'Alex', 'Sam', 'Jordan'],
    ])
    expect(Array.from(table.querySelectorAll('thead tr:first-child th')).map((th) => th.getAttribute('colspan'))).toEqual([null, '1', '3', '3'])
    expect(row(table, 'AGI')).toEqual(['$290,000.00', '$180,000.00', '$110,000.00', '-$1,500.00', '$180,000.00', '$110,000.00', '-$1,500.00'])
    expect(row(mainTable(2024), 'Total')).toEqual(['$60,000.00', '$61,250.00', '$61,550.00'])
    // Three returns behind a rule read "All", never "Both".
    expect(row(mainTable(2024), 'Deduction')).toEqual(['Standard', 'All standard', 'Each return’s better one'])
  })

  it('ghosts the first load, banners a failure with its Retry, and keeps a stale answer up', () => {
    renderPanel(null, { busy: true })
    expect(screen.getByText('Loading the filing-status comparison…')).toBeTruthy()
    expect((document.querySelector('.skeleton-body') as HTMLElement).style.height).toBe(
      `${FEED_SKELETON.taxesFiling}px`,
    )
    cleanup()

    const failed = renderPanel(null, {
      error: "Couldn't load the 2024 filing-status comparison — comparison unavailable",
    })
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain("Couldn't load the 2024 filing-status comparison — comparison unavailable")
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry the filing-status comparison' }))
    expect(failed.onRetry).toHaveBeenCalledTimes(1)
    cleanup()

    renderPanel(jointWins(2024), { error: 'Network down' })
    expect(screen.getByRole('alert').textContent).toContain('the comparison may be showing earlier data.')
    expect(screen.getByRole('heading', { name: /^Filing status — 2024/ })).toBeTruthy()
  })
})

// The recommended option in green (2026-12-08 tax-tables redesign spec §1): its tile sits in a slot the
// green rule paints, its badge is the green pill, and its column — in the breakdown and in each return —
// is marked for the wash. Every mark follows isRecommendedColumn, so a year with no recommendation, or an
// unmarried year, wears none.
describe('the recommended option in green (2026-12-08 redesign §1)', () => {
  const columnCells = (table: Element, index: number) =>
    Array.from(table.querySelectorAll('tr')).map((tr) => tr.children[index] as HTMLElement)

  it('marks the joint tile, badge and column when joint is recommended', () => {
    renderPanel(jointWins(2024))

    const joint = tile('Married filing jointly')
    expect(joint.parentElement?.className).toBe('stat-tile-slot filing-recommended')
    expect(joint.querySelector('.stat-badge .filing-recommended-badge')?.textContent).toBe('Recommended')
    expect(joint.querySelector('.filing-recommended-badge svg')?.getAttribute('aria-hidden')).toBe('true')
    // The other option is a plain tile in the row; the reference keeps its own slot.
    expect(tile('Married filing separately').parentElement?.className).toBe('kpi-row')
    expect(tile('If unmarried').parentElement?.className).toBe('stat-tile-slot filing-reference')

    const table = mainTable(2024)
    const header = table.querySelector('thead th.is-recommended')
    expect(header?.textContent).toBe('Married filing jointly Recommended')
    expect(header?.querySelector('.badge')?.className).toBe('badge badge-recommended')
    // Column 1 (after the row labels) is the joint column: every cell of it, header to Deduction.
    expect(columnCells(table, 1).every((cell) => cell.classList.contains('is-recommended'))).toBe(true)
    expect(columnCells(table, 2).some((cell) => cell.classList.contains('is-recommended'))).toBe(false)
    expect(columnCells(table, 3).some((cell) => cell.classList.contains('is-recommended'))).toBe(false)
    expect(table.querySelectorAll('.is-recommended')).toHaveLength(11)
  })

  it('marks the separate column, and its two returns in "Show each return"', () => {
    renderPanel(separateWins(2024))

    expect(tile('Married filing separately').parentElement?.className).toBe('stat-tile-slot filing-recommended')
    expect(tile('Married filing jointly').parentElement?.className).toBe('kpi-row')
    expect(mainTable(2024).querySelector('thead th.is-recommended')?.textContent).toBe(
      'Married filing separately Recommended',
    )

    const each = returnsTable()
    // Row 1 of the head names each status over its returns; row 2 names the returns.
    const [statusRow, returnRow] = Array.from(each.querySelectorAll('thead tr'))
    expect(Array.from(statusRow.querySelectorAll('th.is-recommended')).map((th) => th.textContent)).toEqual([
      'Married filing separately',
    ])
    const marked = Array.from(returnRow.querySelectorAll('th.is-recommended')).map((th) => th.textContent)
    expect(marked).toHaveLength(2)
    // Every body row marks exactly the separate column's two returns.
    for (const tr of Array.from(each.querySelectorAll('tbody tr'))) {
      expect(tr.querySelectorAll('td.is-recommended')).toHaveLength(2)
    }
  })

  it('marks nothing when no column is recommended, or on an unmarried year', () => {
    renderPanel(missingFigures(2024))
    expect(document.querySelector('.filing-recommended')).toBeNull()
    expect(document.querySelector('.is-recommended')).toBeNull()
    cleanup()

    renderPanel(unmarriedByDate(2024))
    expect(document.querySelector('.filing-recommended')).toBeNull()
    expect(document.querySelector('.is-recommended')).toBeNull()
  })
})
