import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../../api/client'

vi.mock('../../../../api/spendingFeed', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../api/spendingFeed')>()),
  fetchSpendingCompare: vi.fn(),
}))
import { fetchSpendingCompare } from '../../../../api/spendingFeed'
import CompareTable from './CompareTable'
import { CATEGORIES, compareMonth } from './spendingFixtures.testing'

// How the transactions compare with what the reader entered (spending-from-transactions spec §10.5).
// Invented figures only.

const details = () => document.querySelector('details.connections-spending-part') as HTMLDetailsElement

function openIt() {
  const element = details()
  element.open = true
  fireEvent(element, new Event('toggle'))
}

function closeIt() {
  const element = details()
  element.open = false
  fireEvent(element, new Event('toggle'))
}

const table = () => screen.findByRole('table', { name: 'Entered and from transactions, by month' })

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('CompareTable — read on first opening', () => {
  it('is closed by default and reads nothing until opened, then only once', async () => {
    vi.mocked(fetchSpendingCompare).mockResolvedValue({ months: [compareMonth()] })
    render(<CompareTable categories={CATEGORIES} version="1:0" />)
    expect(details().open).toBe(false)
    expect(details().querySelector('summary')?.textContent).toBe('How it compares with what you entered')
    expect(fetchSpendingCompare).not.toHaveBeenCalled()
    openIt()
    await table()
    expect(fetchSpendingCompare).toHaveBeenCalledTimes(1)
    expect(fetchSpendingCompare).toHaveBeenCalledWith(6)
    closeIt()
    openIt()
    expect(fetchSpendingCompare).toHaveBeenCalledTimes(1)
  })

  it('says a failed read with a retry that reads again', async () => {
    vi.mocked(fetchSpendingCompare).mockRejectedValueOnce(new ApiError('Not available', 503))
    render(<CompareTable categories={CATEGORIES} version="1:0" />)
    openIt()
    const banner = await screen.findByRole('alert')
    expect(banner.textContent).toMatch(/^Couldn't load the comparison — the server had a problem \(HTTP 503\)/)
    vi.mocked(fetchSpendingCompare).mockResolvedValue({ months: [compareMonth()] })
    fireEvent.click(within(banner).getByRole('button', { name: 'Retry the comparison' }))
    await table()
    expect(fetchSpendingCompare).toHaveBeenCalledTimes(2)
  })
})

describe('CompareTable — the table', () => {
  it('says how far back the transactions reach, above the table', async () => {
    vi.mocked(fetchSpendingCompare).mockResolvedValue({ months: [compareMonth()] })
    render(<CompareTable categories={CATEGORIES} version="1:0" />)
    openIt()
    await table()
    expect(within(details()).getByText(
      'Transactions cover these accounts from Jan 3, 2025. A month you entered by hand includes cards and cash the feed cannot see.',
    )).toBeTruthy()
  })

  it('puts one column per month, newest first, a row per category in list order, and the totals at the foot', async () => {
    vi.mocked(fetchSpendingCompare).mockResolvedValue({
      months: [
        compareMonth(),
        compareMonth({
          month: '2026-10-01',
          entered_total: '700.00',
          feed_total: '388.00',
          rows: [
            { category_id: 8, entered: '300.00', feed: null },
            { category_id: 4, entered: '400.00', feed: '388.00' },
          ],
        }),
      ],
    })
    render(<CompareTable categories={CATEGORIES} version="1:0" />)
    openIt()
    const grid = await table()
    expect(within(grid).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Category', 'Nov 2026', 'Oct 2026'])
    const rows = [...grid.querySelectorAll('tbody tr')].map((row) => [...row.children].map((cell) => cell.textContent))
    expect(rows).toEqual([
      ['Groceries', '$640.00 / $612.40, differs by $27.60', '$400.00 / $388.00, differs by $12.00'],
      ['Dining', '$212.00 / $212.50', '—'],
      ['Bills', '$400.00 / $400.00', '—'],
      ['Old Hobbies', '—', '$300.00 / —, differs by $300.00'],
    ])
    const foot = [...grid.querySelectorAll('tfoot tr')].map((row) => [...row.children].map((cell) => cell.textContent))
    expect(foot).toEqual([['Total', '$1,252.00 / $1,224.90, differs by $27.10', '$700.00 / $388.00, differs by $312.00']])
  })

  it('marks a difference by weight and by words, never by colour alone', async () => {
    vi.mocked(fetchSpendingCompare).mockResolvedValue({ months: [compareMonth()] })
    render(<CompareTable categories={CATEGORIES} version="1:0" />)
    openIt()
    const grid = await table()
    const groceries = grid.querySelector('tbody tr') as HTMLElement
    const cell = groceries.children[1] as HTMLElement
    expect(cell.querySelector('.connections-compare-differs')?.textContent).toBe('$640.00 / $612.40')
    expect(cell.querySelector('.connections-gap')?.textContent).toBe(', differs by $27.60')
    expect(cell.querySelector('.connections-from-feed')?.textContent).toBe('$612.40')
    expect(cell.querySelector('.connections-gap')?.classList.contains('visually-hidden')).toBe(false)
    // Fifty cents apart: no mark.
    const dining = grid.querySelectorAll('tbody tr')[1] as HTMLElement
    expect(dining.querySelector('.connections-compare-differs')).toBeNull()
  })

  it('names a category the list no longer has', async () => {
    vi.mocked(fetchSpendingCompare).mockResolvedValue({
      months: [compareMonth({ rows: [{ category_id: 99, entered: '10.00', feed: '10.00' }] })],
    })
    render(<CompareTable categories={CATEGORIES} version="1:0" />)
    openIt()
    const grid = await table()
    expect(grid.querySelector('tbody tr th')?.textContent).toBe('A removed category')
  })

  it('says so when no ended month has spending entered, with no table', async () => {
    vi.mocked(fetchSpendingCompare).mockResolvedValue({ months: [] })
    render(<CompareTable categories={CATEGORIES} version="1:0" />)
    openIt()
    expect(await within(details()).findByText('No ended month has spending you entered yet, so there is nothing to compare.')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('says when no counting account has a transaction yet', async () => {
    vi.mocked(fetchSpendingCompare).mockResolvedValue({ months: [compareMonth({ covered_from: null })] })
    render(<CompareTable categories={CATEGORIES} version="1:0" />)
    openIt()
    await table()
    expect(within(details()).getByText(/^No counting account has a transaction yet\./)).toBeTruthy()
  })

  it('keeps its table in a box that scrolls sideways inside the card', async () => {
    vi.mocked(fetchSpendingCompare).mockResolvedValue({ months: [compareMonth()] })
    render(<CompareTable categories={CATEGORIES} version="1:0" />)
    openIt()
    const grid = await table()
    await waitFor(() => expect(grid.parentElement?.className).toContain('settings-scroll'))
    expect(grid.querySelector('tbody th')?.className).toContain('col-identity')
  })
})
