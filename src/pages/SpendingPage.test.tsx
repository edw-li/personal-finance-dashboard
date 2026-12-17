import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import { clearSnapshots, isSeeded, setSnapshot } from '../api/snapshotCache'
import { seedSpending } from '../api/pageSnapshots'
import type { SpendingMatrix, SpendingYearly } from '../types/api'
import SpendingPage from './SpendingPage'
import { expectInDocumentOrder } from '../testing/domOrder'
import { addMonths, currentMonthIso } from '../utils/months'
import { formatMonth } from '../utils/format'
import { resetServerTodayForTests, setServerToday } from '../utils/productToday'
import { flowsPart, timeStatus } from '../testing/timeFixtures'
import { fetchSpendingEvidence, REVIEW_LABELS } from '../api/monthReview'
vi.mock('../api/monthReview', async importOriginal => ({ ...await importOriginal<typeof import('../api/monthReview')>(), fetchSpendingEvidence: vi.fn() }))

vi.mock('../api/spending', () => ({
  fetchMatrix: vi.fn(),
  fetchYearly: vi.fn(),
  fetchBudgetSuggestions: vi.fn(),
  seedBudgets: vi.fn(),
}))
// The scope row's month ribbon reads /coverage for its two-tone chips (Plan 1b).
vi.mock('../api/coverage', () => ({ fetchCoverage: vi.fn() }))
// The Transactions view's list and its household (spending-from-transactions spec §12).
vi.mock('../api/bankTransactions', () => ({
  fetchBankTransactions: vi.fn(),
  placeBankTransaction: vi.fn(),
  addBankTransaction: vi.fn(),
  editBankTransaction: vi.fn(),
  removeBankTransaction: vi.fn(),
}))
vi.mock('../api/household', async importOriginal => ({ ...await importOriginal<typeof import('../api/household')>(), fetchHousehold: vi.fn() }))
// echarts needs a real canvas and is NEVER rendered in jsdom (house law) — what each
// chart draws is pinned in its option-builder tests; this marker says which charts are
// up and, via data-* attributes, the option/prop slices these page tests pin: sankey
// links (the flow card), legend.selected (persistence), the first dataZoom entry
// (window persistence), a sampled valueFormatter (the unsigned savings rate) and the
// export name. Clicking a marker stands in for a click on the chart's first month
// (dataIndex 0); mouseEnter/mouseLeave stand in for the legendselectchanged/datazoom
// chart events jsdom cannot raise.
vi.mock('../components/EChart', async () => {
  const { createElement } = await import('react')
  return {
    default: ({
      option,
      onClick,
      ariaLabel,
      onLegendChange,
      onDataZoom,
      animateEntrance = true,
    }: {
      option: {
        series?: {
          type?: string
          data?: unknown[]
          links?: { source?: string; target?: string; value?: number }[]
        }[]
        legend?: { selected?: Record<string, boolean> }
        dataZoom?: { startValue?: number; endValue?: number }[]
        tooltip?: { formatter?: (params: unknown) => string }
        yAxis?: {
          min?: number | ((extent: { min: number; max: number }) => number)
          max?: number | ((extent: { min: number; max: number }) => number)
        }
      }
      onClick?: (params: { dataIndex?: number; seriesIndex?: number }) => void
      ariaLabel?: string
      onLegendChange?: (selected: Record<string, boolean>) => void
      onDataZoom?: (window: { startValue: number; endValue: number }) => void
      animateEntrance?: boolean
    }) =>
      createElement('div', {
        'data-testid': 'echart',
        'aria-label': ariaLabel,
        // A cached paint must render still (2026-08-27 spec §1).
        'data-animate': String(animateEntrance),
        'data-links': (option.series?.[0]?.links ?? [])
          .map((l) => `${l.source}>${l.target}=${l.value}`)
          .join('|'),
        'data-legend-selected': JSON.stringify(option.legend?.selected ?? null),
        'data-zoom': JSON.stringify(option.dataZoom?.[0] ?? null),
        'data-pct-sample':
          option.tooltip?.formatter?.([
            { seriesName: 'Total (incl. payroll)', seriesType: 'line', value: 0.35 },
          ]) ?? '',
        // A6: the bar stacks' raw data arrays — the absent-month gap pin reads them.
        'data-bar-data': JSON.stringify(
          (option.series ?? []).filter((s) => s.type === 'bar').map((s) => s.data ?? []),
        ),
        // The y-axis clamps: a fixed number (2026-09-23 spec §C3's robust axes), or a function
        // sampled at a fixed extent so the pin reads numbers either way.
        'data-y-floor':
          typeof option.yAxis?.min === 'function'
            ? String(option.yAxis.min({ min: -1.8, max: 0.6 }))
            : typeof option.yAxis?.min === 'number' ? String(option.yAxis.min) : '',
        'data-y-ceiling':
          typeof option.yAxis?.max === 'function'
            ? String(option.yAxis.max({ min: -1.8, max: 0.6 }))
            : typeof option.yAxis?.max === 'number' ? String(option.yAxis.max) : '',
        onClick: () => onClick?.({ dataIndex: 0, seriesIndex: 0 }),
        onMouseEnter: () => onLegendChange?.({ 'Net pay': false, 'Sustainable spend': true }),
        // A SECOND legendselectchanged shape, carrying a map disjoint from mouseEnter's:
        // echarts hands each chart its OWN full name→shown map, so this is what a toggle
        // on a sibling chart (different series entirely) looks like arriving at the page.
        onDoubleClick: () => onLegendChange?.({ Rent: false }),
        onMouseLeave: () => onDataZoom?.({ startValue: 1, endValue: 1 }),
      }),
  }
})
import { fetchCoverage } from '../api/coverage'
import { fetchBankTransactions } from '../api/bankTransactions'
import { fetchHousehold } from '../api/household'
import { page as transactionsPage, txn } from '../components/banktransactions/fixtures.testing'
import { fetchBudgetSuggestions, fetchMatrix, fetchYearly, seedBudgets } from '../api/spending'

// --- fixtures ---------------------------------------------------------------------------
// Wire shapes of GET /spending/matrix and /spending/yearly — Decimal strings.

function matrixFixture(over: Partial<SpendingMatrix> = {}): SpendingMatrix {
  return {
    months: ['2026-06-01', '2026-07-01'],
    categories: [
      { id: 1, name: 'Rent', slug: 'rent', sort_order: 0, is_active: true, kind: 'living' },
      {
        id: 2,
        name: 'Groceries',
        slug: 'groceries',
        sort_order: 1,
        is_active: true,
        kind: 'living',
      },
      { id: 3, name: 'Fun', slug: 'fun', sort_order: 2, is_active: true, kind: 'living' },
    ],
    series: [
      { category_id: 1, values: ['2000.00', '2000.00'], budgets: [null, null] },
      { category_id: 2, values: ['600.00', '580.00'], budgets: [null, null] },
      { category_id: 3, values: ['150.00', '0.00'], budgets: [null, null] },
    ],
    totals: ['2750.00', '2580.00'],
    living_total: ['2750.00', '2580.00'],
    tax_total: ['0.00', '0.00'], transfer_total: ['0.00', '0.00'], cash_outflow: ['2750.00', '2580.00'],
    comparison_average: [null, '2750.00'], comparison_count: [0, 1],
    net_pay: ['6000.00', '6000.00'],
    savings_rate: ['0.541666667', '0.57'],
    four_pct_rule: [null, null],
    total_budget: [null, null],
    ...over,
  }
}

const YEARLY: SpendingYearly = {
  years: [
    {
      year: 2026,
      by_category: [
        { category_id: 1, total: '4000.00' },
        { category_id: 2, total: '1180.00' },
        { category_id: 3, total: '150.00' },
      ],
      total: '5330.00',
      net_pay_total: '12000.00',
      savings_rate: '0.568333333',
      living_total: '4000.00',
      tax_total: '1180.00',
      transfer_total: '150.00',
      cash_savings: '6670.00',
      payroll_savings: '2000.00',
      total_savings: '8820.00',
      total_savings_rate: '0.630000',
      months_matched: 7,
    },
  ],
}

// The flow marker is the one whose option carries sankey links.
const openView = async (name: 'Overview' | 'Trends' | 'Budgets' | 'History' | 'Transactions') => {
  fireEvent.click(await screen.findByRole('tab', { name }))
  await waitFor(() => expect(screen.getByRole('tab', { name }).getAttribute('aria-selected')).toBe('true'))
}

const flowMarker = () =>
  screen.getAllByTestId('echart').find((el) => (el.getAttribute('data-links') ?? '') !== '')

// The URL as the router holds it — the deep-link tests pin both directions of the
// drill↔URL sync.
function LocationProbe() {
  const location = useLocation()
  return <span data-testid="location">{`${location.pathname}${location.search}`}</span>
}

function renderPage(entry = '/spending') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <SpendingPage />
      <LocationProbe />
    </MemoryRouter>,
  )
}

// The palette's category entries deep-link by SLUG (2026-09-03 shell spec §9).
it('picks the trend named by ?trend=<slug>, waiting for the matrix, then strips the param', async () => {
  renderPage('/spending?trend=fun')
  // Rent is the biggest all-time category and owns the default seed, so a pressed "Fun"
  // chip can only come from the arrival — which had to survive until the fetch resolved.
  expect(await screen.findByRole('button', { name: 'Fun', pressed: true })).toBeTruthy()
  expect(screen.getByRole('searchbox', { name: 'Search categories' })).toBeTruthy()
  // Consumed, not remembered: a refresh or a Back must not replay the command. waitFor
  // because the router commits its own state in a transition, a beat after the chip.
  // (The scope row writes range= into the URL on arrival, so only the command is pinned.)
  await waitFor(() => expect(screen.getByTestId('location').textContent).not.toContain('trend'))
})

it('ignores a ?trend= slug no category answers to', async () => {
  renderPage('/spending?trend=not-a-category')
  expect(await screen.findByRole('button', { name: 'Rent', pressed: true })).toBeTruthy()
  await waitFor(() => expect(screen.getByTestId('location').textContent).not.toContain('trend'))
})

beforeEach(() => {
  vi.mocked(fetchSpendingEvidence).mockResolvedValue({ month: '2026-07-01', review: null, metrics: [],
    comparison: { id: 'living_spending_comparison_average', definition_version: 'spending-v1', label: 'Previous 12 months', definition: 'Eligible prior months', value: '2750', unit: 'USD', scope: 'household', completeness: 'complete', components: [], source_link: '/spending', source_label: 'Entries', as_of: '2026-09-12', warnings: [] },
    rolling: { id: 'living_spending_rolling_average', definition_version: 'spending-v1', label: 'Rolling average', definition: 'Inclusive eligible months', value: '2665', unit: 'USD', scope: 'household', completeness: 'complete', components: [], source_link: '/spending', source_label: 'Entries', as_of: '2026-09-12', warnings: [] } })
  clearSnapshots()
  // The shared scope remembers range in localStorage, so one test's chip would otherwise
  // become the next test's default (useScope's memory fallback).
  localStorage.clear()
  vi.mocked(fetchMatrix).mockResolvedValue(matrixFixture())
  vi.mocked(fetchYearly).mockResolvedValue(YEARLY)
  // The Budget card fetches its suggestions on mount; an empty answer keeps the page tests
  // about the page.
  vi.mocked(fetchBudgetSuggestions).mockResolvedValue({ window: null, suggestions: [] })
  vi.mocked(fetchCoverage).mockResolvedValue({
    balances: [],
    spending: ['2026-06-01', '2026-07-01'],
    net_pay: ['2026-06-01', '2026-07-01'],
  })
  vi.mocked(fetchHousehold).mockResolvedValue({ people: [], marriage_date: null })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it('previews a single What changed row when several categories share the Other segment', async () => {
  const data = matrixFixture()
  // Large, flat categories take all individual chart slots. The only two movers
  // (Groceries and Fun) therefore have the same destination on the stacked chart.
  for (let id = 10; id < 24; id++) {
    data.categories.push({ ...data.categories[0], id, slug: `fixed-${id}`, name: `Fixed ${id}` })
    data.series.push({ category_id: id, values: ['9000.00', '9000.00'], budgets: [null, null] })
  }
  vi.mocked(fetchMatrix).mockResolvedValue(data)
  renderPage()
  const box = await screen.findByRole('region', { name: 'Category changes' })
  const rows = box.querySelectorAll('tbody tr')
  expect(rows).toHaveLength(2)
  const highlighted = () => Array.from(box.querySelectorAll('tr[data-related]'))
  fireEvent.mouseEnter(rows[0])
  expect(highlighted()).toEqual([rows[0]])
  fireEvent.mouseLeave(rows[0])
  fireEvent.focus(rows[0].querySelector('button')!)
  fireEvent.mouseEnter(rows[1])
  expect(highlighted()).toEqual([rows[1]])
  fireEvent.mouseLeave(rows[1])
  expect(highlighted()).toEqual([rows[0]])
  fireEvent.blur(rows[0].querySelector('button')!)
  expect(highlighted()).toEqual([])
})

it('keeps category changes in a named scroll region with chart colors and unmodified dollar amounts', async () => {
  renderPage()
  const box = await screen.findByRole('region', { name: 'Category changes' })
  expect(box.tabIndex).toBe(0)
  const grocery = within(box).getByRole('button', { name: 'Groceries' }).closest('td')!
  expect(grocery.classList.contains('col-identity')).toBe(true)
  expect(grocery.querySelector<HTMLElement>('.spending-category-key')?.style.background).toMatch(/^var\(--chart-/)
  expect(grocery.nextElementSibling?.textContent).toBe('$580.00')
  expect(within(grocery.closest('tr')!).getAllByRole('img', { name: 'Decrease' })).toHaveLength(2)
  expect(within(box).getByText('Fun').closest('td')!.nextElementSibling?.textContent).toBe('$0.00')
  expect(within(box).queryByText('vs budget')).toBeNull()
})

describe('SpendingPage — the flow card', () => {
  it('draws the latest month by default: categories in stacked-chart order plus Saved', async () => {
    renderPage()
    expect(await screen.findByText('Where Jul 2026 went')).toBeTruthy()
    // All three categories are top-7 here; Fun is 0.00 in July, so it is omitted.
    expect(flowMarker()?.getAttribute('data-links')).toBe(
      'Net pay>Rent=2000|Net pay>Groceries=580|Net pay>Saved=3420',
    )
  })

  it('re-slices to the year client-side on the Year toggle, over its matched months', async () => {
    renderPage()
    await screen.findByText('Where Jul 2026 went')

    fireEvent.click(screen.getByRole('button', { name: 'Year' }))

    // 2026-09-23 review (spec §C1): the year is its window, the months with take-home AND
    // spending, and the card says so.
    expect(await screen.findByText('Where Jun–Jul 2026 went')).toBeTruthy()
    expect(screen.getByText('Months with take-home and spending entered')).toBeTruthy()
    expect(flowMarker()?.getAttribute('data-links')).toBe(
      'Net pay>Rent=4000|Net pay>Groceries=1180|Net pay>Fun=150|Net pay>Saved=6670',
    )
    // Both datasources were already on the page — the toggle never refetches.
    expect(vi.mocked(fetchMatrix)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetchYearly)).toHaveBeenCalledTimes(1)
  })

  // 2026-09-23 review: on prod the Year view paired Jan–Aug net pay with Jan–Sep spending and
  // said Saved $148.74 beside the Overview's $2,220.97. August here has spending and no take-home.
  it('leaves a spend-only month out of the year and names it, like the Overview money flow', async () => {
    const three = (a: string, b: string, c: string) => [a, b, c]
    vi.mocked(fetchMatrix).mockResolvedValue(
      matrixFixture({
        months: ['2026-06-01', '2026-07-01', '2026-08-01'],
        series: [
          { category_id: 1, values: three('2000.00', '2000.00', '2000.00'), budgets: [null, null, null] },
          { category_id: 2, values: three('600.00', '580.00', '580.00'), budgets: [null, null, null] },
          { category_id: 3, values: three('150.00', '0.00', '0.00'), budgets: [null, null, null] },
        ],
        totals: three('2750.00', '2580.00', '2580.00'),
        living_total: three('2750.00', '2580.00', '2580.00'),
        tax_total: three('0.00', '0.00', '0.00'), transfer_total: three('0.00', '0.00', '0.00'),
        cash_outflow: three('2750.00', '2580.00', '2580.00'),
        comparison_average: [null, '2750.00', '2665.00'], comparison_count: [0, 1, 2],
        net_pay: ['6000.00', '6000.00', null],
        savings_rate: ['0.541666667', '0.57', null],
        four_pct_rule: [null, null, null],
        total_budget: [null, null, null],
      }),
    )
    renderPage()
    // The flow opens on the latest month, which has no take-home to fan out yet.
    await screen.findByText('Where Aug 2026 went')
    fireEvent.click(screen.getByRole('button', { name: 'Year' }))
    expect(await screen.findByText('Where Jun–Jul 2026 went')).toBeTruthy()
    expect(screen.getByText('Aug 2026 spending ($2,580.00) is shown once its take-home is entered.')).toBeTruthy()
    // Saved is the rollup's cash saved over Jun–Jul, which the matrix confirms to the cent.
    expect(flowMarker()?.getAttribute('data-links')).toBe(
      'Net pay>Rent=4000|Net pay>Groceries=1180|Net pay>Fun=150|Net pay>Saved=6670',
    )
  })

  it('follows the drilled month (the pie month is the flow month)', async () => {
    renderPage()
    await screen.findByText('Where Jul 2026 went')

    // The FIRST marker is the top bars chart; a click drills into month index 0.
    fireEvent.click(screen.getAllByTestId('echart')[0])

    expect(await screen.findByText('Where Jun 2026 went')).toBeTruthy()
    expect(flowMarker()?.getAttribute('data-links')).toBe(
      'Net pay>Rent=2000|Net pay>Groceries=600|Net pay>Fun=150|Net pay>Saved=3250',
    )
  })

  it('asks for net pay instead of drawing a blank canvas', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(matrixFixture({ net_pay: [null, null] }))
    renderPage()

    expect(
      await screen.findByText('Enter net pay for Jul 2026 to see the flow.'),
    ).toBeTruthy()
    expect(flowMarker()).toBeUndefined()
  })
})

describe('SpendingPage — chart aria', () => {
  it('names the heatmap and the sankey for assistive tech', async () => {
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    await openView('History')
    expect(
      document.querySelector('[aria-label="Heatmap of spend per category per month"]'),
    ).not.toBeNull()
    expect(
      document.querySelector(
        '[aria-label="Sankey flow of where Jul 2026 went, from net pay into categories and savings"]',
      ),
    ).not.toBeNull()
  })
})

describe('SpendingPage — tooltip fixes', () => {
  it('prints the savings-rate tooltip unsigned — a rate is a level, not a movement', async () => {
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    await openView('Trends')
    const samples = screen
      .getAllByTestId('echart')
      .map((el) => el.getAttribute('data-pct-sample'))
    // The savings chart's grammar tooltip, sampled at 0.35 — a rate is a level, unsigned.
    expect(samples.some((sample) => sample?.includes('35.0%'))).toBe(true)
    expect(samples.some((sample) => sample?.includes('+35.0%'))).toBe(false)
  })

  it('opts the bars chart into the export menu as "spending"', async () => {
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    expect(screen.getByRole('group', { name: 'Export spending' })).toBeTruthy()
  })

  it('captions every inside-zoom chart — bars, savings rate, trends — and nothing else', async () => {
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    expect(screen.getAllByText('ctrl+scroll to zoom · drag to pan')).toHaveLength(1)
    await openView('Trends')
    expect(screen.getAllByText('ctrl+scroll to zoom · drag to pan')).toHaveLength(3)
  })
})

describe('SpendingPage — the grammar mounts (charts C3)', () => {
  it('mounts each task view on demand with chart labels and export rows', async () => {
    renderPage()
    await screen.findByText(/Monthly entries vs take-home/)
    expect(screen.getAllByRole('group', { name: /Export/ })).toHaveLength(2)
    expect(screen.getByLabelText(/Stacked bar chart of all monthly category entries/)).toBeTruthy()
    expect(screen.queryByLabelText(/Heatmap of spend per category per month/)).toBeNull()
    expect(fetchBudgetSuggestions).not.toHaveBeenCalled()
    await openView('Trends')
    expect(screen.getAllByRole('group', { name: /Export/ })).toHaveLength(3)
    expect(screen.getByLabelText(/Line chart of the selected categories/)).toBeTruthy()
    await openView('History')
    expect(screen.getAllByRole('group', { name: /Export/ })).toHaveLength(1)
    expect(screen.getByLabelText(/Heatmap of spend per category per month/)).toBeTruthy()
    await openView('Budgets')
    await waitFor(() => expect(fetchBudgetSuggestions).toHaveBeenCalledTimes(1))
    await openView('Overview')
    expect(screen.getAllByRole('group', { name: /Export/ })).toHaveLength(2)
  })

  it('F1: the heatmap opens on Row, switches modes, and hides dormant rows behind a toggle', async () => {
    // The shared fixture has no never-spent category; F1's toggle needs one.
    vi.mocked(fetchMatrix).mockResolvedValue(
      matrixFixture({
        categories: [
          ...matrixFixture().categories,
          {
            id: 4,
            name: 'Dormant',
            slug: 'dormant',
            sort_order: 3,
            is_active: true,
            kind: 'living',
          },
        ],
        series: [
          ...matrixFixture().series,
          { category_id: 4, values: ['0.00', '0.00'], budgets: [null, null] },
        ],
      }),
    )
    renderPage()
    await openView('History')
    await screen.findByText(/Month × category heatmap/)
    expect(screen.getByRole('button', { name: 'Row' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'vs average' }))
    expect(screen.getByRole('button', { name: 'vs average' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    fireEvent.click(screen.getByRole('button', { name: /Show 1 dormant/ }))
    expect(screen.getByRole('button', { name: /Hide 1 dormant/ })).toBeTruthy()
  })

  it('keeps all three category views visible with separate charts and export controls', async () => {
    renderPage()
    await openView('Trends')
    await screen.findByRole('heading', { name: 'Category changes' })
    const card = (name: string) => screen.getByRole('heading', { name }).closest('section.card') as HTMLElement
    const savings = card('Savings rate')
    const changes = card('Category changes')
    const compare = card('Compare categories')
    const all = card('All categories')
    expect(screen.queryByRole('group', { name: 'Trend view' })).toBeNull()
    for (const c of [savings, all]) expect(c.closest('.chart-card-slot')?.classList.contains('span-12')).toBe(true)
    expect(savings.querySelector('.chart-card-controls')).toBeNull()
    expect(changes.classList.contains('span-6')).toBe(true)
    expect(compare.closest('.chart-card-slot')?.classList.contains('span-6')).toBe(true)
    expect(within(changes).getByRole('button', { name: 'vs budget' })).toBeTruthy()
    expect(within(compare).getByLabelText(/Line chart of the selected categories/)).toBeTruthy()
    expect(within(compare).getByRole('group', { name: 'Export category-trends' })).toBeTruthy()
    expect(within(all).getByRole('group', { name: 'Export all-categories' })).toBeTruthy()
    expect(within(all).getByLabelText(/Small multiples/)).toBeTruthy()
    expect(within(all).queryByText(/ctrl\+scroll/)).toBeNull()
    expect(within(compare).getByText(/ctrl\+scroll/)).toBeTruthy()
  })

  it('orders small charts independently, then lands on Compare without resetting the baseline or sort', async () => {
    renderPage()
    await openView('Trends')
    const grid = await screen.findByLabelText(/Small multiples/)
    const order = screen.getByLabelText('Order category charts') as HTMLSelectElement
    const average = screen.getByRole('button', { name: 'vs 12-mo avg' })
    fireEvent.click(average)
    fireEvent.change(order, { target: { value: 'name' } })
    fireEvent.click(grid) // the first series in alphabetical order is Fun
    expect(screen.getByRole('button', { name: 'Fun', pressed: true })).toBeTruthy()
    const compare = screen.getByRole('heading', { name: 'Compare categories' })
    await waitFor(() => expect(document.activeElement).toBe(compare))
    expect(screen.getByLabelText(/Small multiples/)).toBe(grid)
    expect(average.getAttribute('aria-pressed')).toBe('true')
    expect(order.value).toBe('name')
    fireEvent.change(screen.getByLabelText('Open category history'), { target: { value: '2' } })
    expect(screen.getByRole('button', { name: 'Groceries', pressed: true })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Fun', pressed: true })).toBeNull()
    expect(screen.getByLabelText(/Small multiples/)).toBe(grid)
  })

  it('closes the expanded grid when opening a category, including with an empty comparison', async () => {
    renderPage()
    await openView('Trends')
    fireEvent.click(await screen.findByRole('button', { name: 'Clear selection' }))
    expect(screen.queryByLabelText(/Line chart of the selected categories/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Expand All categories' }))
    const expanded = screen.getByRole('dialog', { name: 'All categories expanded chart' })
    fireEvent.change(within(expanded).getByLabelText('Open category history'), { target: { value: '3' } })
    expect(screen.queryByRole('dialog', { name: 'All categories expanded chart' })).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Compare categories' })))
    expect(screen.getByRole('button', { name: 'Fun', pressed: true })).toBeTruthy()
    expect(screen.getByLabelText(/Small multiples/)).toBeTruthy()
  })

  it('the hero tiles follow the VIEWED month, not the latest one', async () => {
    renderPage()
    await screen.findByText(/Monthly entries vs take-home/)
    const spendTile = (label: string) =>
      screen.getByText(label).closest('.stat-tile')?.querySelector('.stat-value')?.textContent
    expect(spendTile('Living spending — Jul 2026')).toBe('$2,580.00')
    expect(screen.getByText('57.0%')).toBeTruthy() // July's rate
    fireEvent.click(screen.getAllByTestId('echart')[0]) // drill June (dataIndex 0)
    await screen.findByText('Living spending — Jun 2026')
    expect(spendTile('Living spending — Jun 2026')).toBe('$2,750.00') // June's total, not July's
    expect(screen.getByText('54.2%')).toBeTruthy()
    expect(screen.queryByText('57.0%')).toBeNull()
  })
})

describe('SpendingPage — ?month= deep link (2026-08-25 spec §2d)', () => {
  it('opens the month drill-in straight from the URL', async () => {
    renderPage('/spending?month=2026-06')
    expect(await screen.findByText('Jun 2026 breakdown')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'All months' })).toBeTruthy()
  })

  it('ignores a month the matrix does not carry — no drill, no crash', async () => {
    renderPage('/spending?month=banana')
    expect(await screen.findByText(/Monthly entries vs take-home/)).toBeTruthy()
    expect(screen.queryByLabelText(/Donut chart of/)).toBeNull()
  })

  it('mirrors a bar-click drill into the URL and clears it on the way back', async () => {
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    fireEvent.click(screen.getAllByTestId('echart')[0]) // the bars chart, dataIndex 0
    expect(await screen.findByText('Jun 2026 breakdown')).toBeTruthy()
    // The drill matches matrix.months entries (YYYY-MM-01, the wire's date grammar) but
    // the URL carries the shared scope's short month.
    expect(screen.getByTestId('location').textContent).toContain('month=2026-06')
    fireEvent.click(screen.getByRole('button', { name: 'All months' }))
    await screen.findByText(/Monthly entries vs take-home/)
    expect(screen.getByTestId('location').textContent).not.toContain('month=')
  })
})

describe('SpendingPage — snapshot cache (2026-08-27 spec §1)', () => {
  it('paints instantly from a seeded snapshot and still revalidates', () => {
    setSnapshot('spending', { matrix: matrixFixture(), yearly: YEARLY })
    // Never-resolving fetches: whatever is on screen came from the seed alone.
    vi.mocked(fetchMatrix).mockReturnValue(new Promise(() => {}))
    vi.mocked(fetchYearly).mockReturnValue(new Promise(() => {}))
    renderPage()
    // Content only the matrix can produce, up on the very first paint.
    expect(screen.getByText('Where Jul 2026 went')).toBeTruthy()
    expect(screen.getAllByTestId('echart').length).toBeGreaterThan(0)
    // The PAGE's skeleton, exactly ('Loading…'): the Budget card's suggestions GET is not
    // snapshot-cached, so its own hint legitimately says "Loading suggestions…" on this paint.
    expect(screen.queryByText('Loading…')).toBeNull()
    // …and the revalidation went out anyway.
    expect(vi.mocked(fetchMatrix)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetchYearly)).toHaveBeenCalledTimes(1)
  })

  it('a changed revalidation payload updates the page', async () => {
    setSnapshot('spending', { matrix: matrixFixture(), yearly: YEARLY })
    vi.mocked(fetchMatrix).mockResolvedValue(
      matrixFixture({ months: ['2026-06-01', '2026-09-01'], net_pay: ['6000.00', '7000.00'] }),
    )
    renderPage()
    // The seed painted July; the revalidation carries September instead.
    expect(screen.getByText('Where Jul 2026 went')).toBeTruthy()
    expect(await screen.findByText('Where Sep 2026 went')).toBeTruthy()
  })

  it('stills the charts on a cached paint and lets them animate once data changes', async () => {
    setSnapshot('spending', { matrix: matrixFixture(), yearly: YEARLY })
    vi.mocked(fetchMatrix).mockResolvedValue(
      matrixFixture({ months: ['2026-06-01', '2026-09-01'], net_pay: ['6000.00', '7000.00'] }),
    )
    renderPage()
    expect(
      screen.getAllByTestId('echart').every((el) => el.getAttribute('data-animate') === 'false'),
    ).toBe(true)
    await screen.findByText('Where Sep 2026 went')
    expect(
      screen.getAllByTestId('echart').every((el) => el.getAttribute('data-animate') === 'true'),
    ).toBe(true)
  })

  it('leaves the charts still when the revalidation payload is identical', async () => {
    setSnapshot('spending', { matrix: matrixFixture(), yearly: YEARLY })
    const { container } = renderPage()
    const grid = () => container.querySelector('.loading-dim') as HTMLElement
    expect(grid().classList.contains('is-loading')).toBe(true) // revalidating under the dim
    // The dim lifting is the revalidation landing — .finally runs on every resolution.
    await waitFor(() => expect(grid().classList.contains('is-loading')).toBe(false))
    // Same bytes back: setFromCache(false) is skipped, so nothing re-dances.
    expect(
      screen.getAllByTestId('echart').every((el) => el.getAttribute('data-animate') === 'false'),
    ).toBe(true)
  })

  // Overview's matrix and rollup are this page's own pair (2026-12-15 design idea 5): the seeded
  // first visit paints at once with no skeleton and still arrives; the revisit is a cached paint.
  it('paints a seeded first visit at once, as an arrival, and a revisit as a cached paint', async () => {
    seedSpending({ matrix: matrixFixture(), yearly: YEARLY })
    const first = renderPage()
    expect(first.container.querySelector('.page-skeleton')).toBeNull()
    expect(screen.getByText('Where Jul 2026 went')).toBeTruthy()
    expect(screen.getAllByTestId('echart').every((el) => el.getAttribute('data-animate') === 'true')).toBe(true)
    expect(first.container.querySelector('.page-frame-body')?.getAttribute('data-arrival')).toBe('fresh')
    expect(vi.mocked(fetchMatrix)).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(first.container.querySelector('.loading-dim.is-loading')).toBeNull())
    first.unmount()

    const second = renderPage()
    expect(second.container.querySelector('.page-skeleton')).toBeNull()
    expect(screen.getAllByTestId('echart').every((el) => el.getAttribute('data-animate') === 'false')).toBe(true)
    expect(second.container.querySelector('.page-frame-body')?.hasAttribute('data-arrival')).toBe(false)
  })

  it('replaces the seed when the revalidation answers differently', async () => {
    seedSpending({ matrix: matrixFixture(), yearly: YEARLY })
    vi.mocked(fetchMatrix).mockResolvedValue(
      matrixFixture({ months: ['2026-06-01', '2026-09-01'], net_pay: ['6000.00', '7000.00'] }),
    )
    renderPage()
    expect(screen.getByText('Where Jul 2026 went')).toBeTruthy()
    expect(await screen.findByText('Where Sep 2026 went')).toBeTruthy()
    expect(isSeeded('spending')).toBe(false)
  })
})

// The ghost a loading view stands while the matrix is out (2026-12-16 secondary tabs §0.6): Budgets is ONE
// card, measured at 589px in Edge on live data (a ghost card draws 60 around its body); History keeps two.
describe('SpendingPage — loading ghosts', () => {
  const ghosts = () => Array.from(document.querySelectorAll<HTMLElement>('.page-skeleton .skeleton-body'), (body) => body.style.height)

  it('stands one Budgets card at the loaded card’s height', () => {
    vi.mocked(fetchMatrix).mockReturnValue(new Promise(() => {}))
    vi.mocked(fetchYearly).mockReturnValue(new Promise(() => {}))
    renderPage('/spending?section=budgets')
    expect(ghosts()).toEqual(['529px'])
  })

  it('keeps History’s two ghosts', () => {
    vi.mocked(fetchMatrix).mockReturnValue(new Promise(() => {}))
    vi.mocked(fetchYearly).mockReturnValue(new Promise(() => {}))
    renderPage('/spending?section=history')
    expect(ghosts()).toEqual(['390px', '260px'])
  })
})

describe('SpendingPage — legend + zoom persistence (2026-08-25 spec §2e)', () => {
  it('keeps legend toggles across an option rebuild — the budget-line reset bug dies', async () => {
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    const bars = screen.getAllByTestId('echart')[0]
    // Before any toggle: only the shipped default rides legend.selected.
    expect(bars.getAttribute('data-legend-selected')).toBe(
      JSON.stringify({ 'Total budget': false }),
    )
    fireEvent.mouseEnter(bars) // stands in for legendselectchanged {'Net pay': false, 'Sustainable spend': true}
    // Rebuild the options with a fresh identity — a range pick, which the scope row turns
    // into a URL write and the page mirrors back into `range` (the shared default is 1Y,
    // so All is the change here).
    fireEvent.click(screen.getByRole('button', { name: 'All' }))
    expect(
      JSON.parse(
        screen.getAllByTestId('echart')[0].getAttribute('data-legend-selected') ?? '{}',
      ),
    ).toEqual({ 'Total budget': false, 'Net pay': false, 'Sustainable spend': true })
  })

  it('merges a sibling chart’s picks instead of clobbering — no series resurrects', async () => {
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    await openView('Trends')
    // The two charts that mirror legend picks are exactly the ones carrying a
    // legend.selected map: [0] the stacked bars, [1] the category trends.
    const legendCharts = () =>
      screen
        .getAllByTestId('echart')
        .filter((el) => (el.getAttribute('data-legend-selected') ?? 'null') !== 'null')
    expect(legendCharts()).toHaveLength(2)
    fireEvent.mouseEnter(legendCharts()[0]) // bars hide 'Net pay'
    // Now a toggle on the TRENDS chart, whose map knows nothing of the bars' series.
    // Replacing the page map here is what resurrected the bars' hidden lines.
    fireEvent.doubleClick(legendCharts()[1]) // trends hide 'Rent'
    expect(JSON.parse(legendCharts()[0].getAttribute('data-legend-selected') ?? '{}')).toEqual({
      'Total budget': false,
      'Net pay': false, // STAYS hidden — the whole point
      'Sustainable spend': true,
      Rent: false, // and the sibling's pick rides along, inert where no series claims it
    })
  })

  it('mirrors a manual window into every sibling time chart and snaps back on a chip', async () => {
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    fireEvent.mouseLeave(screen.getAllByTestId('echart')[0]) // datazoom {startValue:1, endValue:1}
    await openView('Trends')
    const zoomed = screen
      .getAllByTestId('echart')
      .filter((el) => (el.getAttribute('data-zoom') ?? 'null') !== 'null')
    // bars + savings rate + category trends share the window; the heatmap (whole by
    // design) and the flow sankey never zoom.
    expect(zoomed).toHaveLength(3)
    for (const el of zoomed) {
      const zoom = JSON.parse(el.getAttribute('data-zoom') ?? '{}') as {
        startValue?: number
        endValue?: number
      }
      expect(zoom.startValue).toBe(1)
      expect(zoom.endValue).toBe(1)
    }
    // Chips overwrite the shared state — fresh {preset}, no window (snap-back contract).
    fireEvent.click(screen.getByRole('button', { name: 'All' }))
    const snapped = JSON.parse(
      screen.getAllByTestId('echart')[0].getAttribute('data-zoom') ?? '{}',
    ) as { startValue?: number; endValue?: number }
    expect(snapped.startValue).toBe(0)
    expect(snapped.endValue).toBeUndefined()
  })
})

describe('SpendingPage — absent ≠ zero and axis honesty (2026-08-31 tier-1 A6/A7)', () => {
  // August is cashflow-only: net pay entered, no spending rows at all. The server's
  // matrix sums an absent month's total to "0.00" (never null), which is exactly why the
  // page must judge enteredness on the SERIES.
  const withAbsentMonth = () =>
    matrixFixture({
      months: ['2026-06-01', '2026-07-01', '2026-08-01'],
      series: [
        { category_id: 1, values: ['2000.00', '2000.00', null], budgets: [null, null, null] },
        { category_id: 2, values: ['600.00', '580.00', null], budgets: [null, null, null] },
        { category_id: 3, values: ['150.00', '0.00', null], budgets: [null, null, null] },
      ],
      totals: ['2750.00', '2580.00', '0.00'],
      living_total: ['2750.00', '2580.00', '0.00'],
      tax_total: ['0.00', '0.00', '0.00'], transfer_total: ['0.00', '0.00', '0.00'],
      cash_outflow: ['2750.00', '2580.00', '0.00'],
      comparison_average: [null, '2750.00', '2665.00'], comparison_count: [0, 1, 2],
      net_pay: ['6000.00', '6000.00', '6000.00'],
      savings_rate: ['0.541666667', '0.57', '1.000000'],
      four_pct_rule: [null, null, null],
      total_budget: [null, null, null],
    })

  it('gaps the bars on a net-pay-only month instead of drawing a $0 stack (A6)', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(withAbsentMonth())
    renderPage()
    await screen.findByText('Where Aug 2026 went')
    const bars = screen.getAllByTestId('echart')[0]
    const data = JSON.parse(bars.getAttribute('data-bar-data') ?? '[]') as (number | null)[][]
    // Three categories + Other, each with a NULL (not 0) in August's slot → echarts gaps.
    expect(data).toHaveLength(4)
    expect(data.every((serie) => serie[2] === null)).toBe(true)
    // Entered months keep their numbers (Rent is the biggest all-time total → series 0).
    expect(data[0][0]).toBe(2000)
  })

  it('excludes absent months from the 12-month average (A6)', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(withAbsentMonth())
    renderPage()
    await screen.findByText('Where Aug 2026 went')
    // (2750 + 2580) / 2 — the cashflow-only August no longer dilutes it to a /3.
    expect(screen.getByText('$2,665.00')).toBeTruthy()
  })

  it('clamps the savings-rate floor at −100% and tops it a nice step above the data (§C3)', async () => {
    // 2026-09-23 spec §C3 replaces A7's expanding floor: one −1,073% month set the axis to
    // −1100% and flattened three years into a band. The floor is FIXED now (a month below it
    // draws off the edge with a marker), and the top is the next nice step over the best
    // month (57% → 100%), never the data max itself.
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    await openView('Trends')
    const savings = screen
      .getAllByTestId('echart')
      .find((el) => (el.getAttribute('data-y-floor') ?? '') !== '')
    expect(savings?.getAttribute('data-y-floor')).toBe('-1')
    expect(savings?.getAttribute('data-y-ceiling')).toBe('1')
  })
})

// Code review 13 (2026-09-23 spec §C5): the '*' a month axis puts on a month in progress is
// said in words under each card that draws it, and each card's table twin names the month. A
// month AFTER this one is in progress whatever today is, so the fixture holds on any date.
describe('SpendingPage — the month in progress in words', () => {
  const ahead = addMonths(currentMonthIso(), 1)
  const withAhead = () =>
    matrixFixture({
      months: ['2026-07-01', ahead],
      default_month: '2026-07-01',
    })

  it('footnotes Monthly entries and names the month in its data table', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(withAhead())
    renderPage()
    const bars = await screen.findByLabelText(/Stacked bar chart of all monthly category entries/)
    const card = bars.closest('.chart-card') as HTMLElement
    expect(within(card).getByText('* Month in progress')).toBeTruthy()
    fireEvent.click(within(card).getByRole('button', { name: 'Table' }))
    const table = within(card).getByRole('table')
    expect(within(table).getByRole('columnheader', { name: 'Period' })).toBeTruthy()
    expect(within(table).getByText('Future month (in progress)')).toBeTruthy()
    expect(within(table).getByText('Whole month')).toBeTruthy()
  })

  it('footnotes the heatmap and flags its column in the data table', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(withAhead())
    renderPage()
    await screen.findByLabelText(/Stacked bar chart of all monthly category entries/)
    await openView('History')
    const heat = await screen.findByLabelText(/Heatmap of spend per category per month/)
    const card = heat.closest('.chart-card') as HTMLElement
    expect(within(card).getByText('* Month in progress')).toBeTruthy()
    fireEvent.click(within(card).getByRole('button', { name: 'Table' }))
    expect(within(within(card).getByRole('table')).getByRole('columnheader', { name: `${ahead} (in progress)` })).toBeTruthy()
  })

  it('has no footnote when no month is in progress', async () => {
    renderPage()
    const bars = await screen.findByLabelText(/Stacked bar chart of all monthly category entries/)
    expect(within(bars.closest('.chart-card') as HTMLElement).queryByText('* Month in progress')).toBeNull()
  })

  // Review round 3 (2026-12-09 dialog surfaces): the bars' explain dialog notes what their tooltip head
  // says of the month, in its words — from a Table twin row and from a ?month= alike. A whole month
  // notes nothing, and neither does the savings rate, whose tooltip draws every month whole.
  it('notes the month under way on the bars’ explain dialog, from a row and from ?month=', async () => {
    const notesOf = (label: string) =>
      [...screen.getByRole('article', { name: `${label} selected values` }).querySelectorAll('.explain-notes li')].map(
        (note) => note.textContent,
      )
    vi.mocked(fetchMatrix).mockResolvedValue(withAhead())
    renderPage()
    const bars = await screen.findByLabelText(/Stacked bar chart of all monthly category entries/)
    const card = bars.closest('.chart-card') as HTMLElement
    fireEvent.click(within(card).getByRole('button', { name: 'Table' }))
    fireEvent.click(within(card).getByRole('button', { name: `Inspect ${formatMonth(ahead)}` }))
    expect(notesOf(formatMonth(ahead))).toEqual(['Future month (in progress)'])
    fireEvent.click(within(card).getByRole('button', { name: 'Inspect Jul 2026' }))
    expect(notesOf('Jul 2026')).toEqual([])
    cleanup()
    renderPage(`/spending?month=${ahead.slice(0, 7)}`)
    expect(await screen.findByRole('article', { name: `${formatMonth(ahead)} selected values` })).toBeTruthy()
    expect(notesOf(formatMonth(ahead))).toEqual(['Future month (in progress)'])
  })
})

describe('SpendingPage — task views', () => {
  it('pins keyboard-accessible table details while keeping the chart and month context across views', async () => {
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    const bars = screen.getByLabelText(/Stacked bar chart of all monthly category entries/)
    const card = bars.closest('.chart-card') as HTMLElement
    fireEvent.click(within(card).getByRole('button', { name: 'Table' }))
    fireEvent.click(within(card).getByRole('button', { name: 'Inspect Jun 2026' }))
    expect(await screen.findByText('Jun 2026 breakdown')).toBeTruthy()
    expect(screen.queryByText(/^Pinned:/)).toBeNull()
    expect(screen.getByLabelText(/Stacked bar chart of all monthly category entries/)).toBe(bars)
    const values = screen.getByRole('article', { name: 'Jun 2026 selected values' })
    expect(within(values).getByRole('link', { name: 'Open monthly entries' }).getAttribute('href')).toBe('/update?month=2026-06-01&step=spending')
    expect(screen.getByTestId('location').textContent).toContain('month=2026-06')
    await openView('Trends')
    await openView('Overview')
    expect(screen.queryByText(/^Pinned:/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Inspect Jun 2026', pressed: true })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'All months' }))
    expect(screen.queryByText('Jun 2026 breakdown')).toBeNull()
    expect(screen.getByTestId('location').textContent).not.toContain('month=')
    expect(screen.getByLabelText(/Stacked bar chart of all monthly category entries/)).toBe(bars)
  })

  it('groups trends, budgets and full history into focused sections and preserves their order', async () => {
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Overview', 'Trends', 'Budgets', 'History', 'Transactions'])
    expect(screen.queryByRole('heading', { name: /Budgets — / })).toBeNull()
    await openView('Trends')
    const savings = screen.getByRole('heading', { name: /^Savings rate$/ })
    const changes = screen.getByRole('heading', { name: 'Category changes' })
    const compare = screen.getByRole('heading', { name: 'Compare categories' })
    const all = screen.getByRole('heading', { name: 'All categories' })
    expectInDocumentOrder(savings, changes)
    expectInDocumentOrder(changes, compare)
    expectInDocumentOrder(compare, all)
    expect(screen.queryByRole('heading', { name: /Yearly rollups/ })).toBeNull()
    await openView('Budgets')
    expect(screen.getByRole('heading', { name: /Budgets — / })).toBeTruthy()
    await openView('History')
    const heatmap = screen.getByRole('heading', { name: /Month × category heatmap/ })
    const yearly = screen.getByRole('heading', { name: /Yearly rollups/ })
    expectInDocumentOrder(heatmap, yearly)
    expect(screen.getByText('Full recorded history')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: /^Savings rate$/ })).toBeNull()
  })
})

describe('SpendingPage — reviewed-month metrics', () => {
  const tileValue = (label: string) => screen.getByText(label).closest('.stat-tile')?.querySelector('.stat-value')?.textContent

  it('defaults to the eligible month supplied by the server and lets a user inspect a newer incomplete month', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(matrixFixture({ default_month: '2026-06-01', review_state: ['closed', 'in_progress'] }))
    // The server answers the default request for ITS default month and `?month=` for the month
    // asked. (The file-wide mock claims July for every call, which would let the default answer
    // serve the July drill below with no request at all — 2026-09-23 spec §P3.)
    const base = await fetchSpendingEvidence()
    vi.mocked(fetchSpendingEvidence).mockClear()
    vi.mocked(fetchSpendingEvidence).mockImplementation(async (month) => ({ ...base, month: month ?? '2026-06-01' }))
    renderPage()
    expect(await screen.findByText('Where Jun 2026 went')).toBeTruthy()
    // One evidence request on load: the default answer IS June's.
    expect(vi.mocked(fetchSpendingEvidence).mock.calls).toEqual([[]])
    expect(tileValue('Living spending — Jun 2026')).toBe('$2,750.00')
    const june = screen.getByText('Living spending — Jun 2026').closest('.stat-tile') as HTMLElement
    expect(june.querySelector('.stat-badge')).toBeNull() // a closed month wears no badge
    expect(june.querySelector('.stat-delta')?.textContent).toBe('No tax or transfers')
    fireEvent.click(await screen.findByRole('button', { name: /^Jul 2026/ }))
    expect(await screen.findByText('Where Jul 2026 went')).toBeTruthy()
    expect(tileValue('Living spending — Jul 2026')).toBe('$2,580.00')
    const july = screen.getByText('Living spending — Jul 2026').closest('.stat-tile') as HTMLElement
    expect(july.querySelector('.stat-badge')?.textContent).toBe(REVIEW_LABELS.in_progress)
    expect(july.querySelector('.stat-delta')?.textContent).toBe('No tax or transfers')
    // T3/L4: no bare line under the tiles and no third door into the wizard.
    expect(document.querySelector('.spending-metric-context')).toBeNull()
    expect(screen.queryByRole('link', { name: 'Review month' })).toBeNull()
    await waitFor(() => expect(fetchSpendingEvidence).toHaveBeenLastCalledWith('2026-07-01'))
    expect(vi.mocked(fetchSpendingEvidence).mock.calls).toEqual([[], ['2026-07-01']]) // the drill: one more
  })

  it('shows no invented default headline when there is no eligible month', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(matrixFixture({ default_month: null }))
    renderPage()
    expect(await screen.findByLabelText(/Stacked bar chart of all monthly category entries/)).toBeTruthy()
    expect(screen.queryByText('Living spending — Jul 2026')).toBeNull()
    fireEvent.click(screen.getByLabelText(/Stacked bar chart of all monthly category entries/))
    expect(await screen.findByText('Living spending — Jun 2026')).toBeTruthy()
  })

  // 2026-09-25 polish spec §4.4: the two bare tiles get a real second line — the month before, from the
  // matrix (up is good for both) — and the row reserves its badge and delta lines (§4.3).
  it('compares savings and net pay with the month before, and keeps the row steady', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(matrixFixture())
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    const delta = (label: string) => within(document.querySelector('.kpi-row') as HTMLElement).getByText(label).closest('.stat-tile')?.querySelector('.stat-delta')
    // 57.0% against June's 54.2%: 2.8 points up, green.
    expect(delta('Savings rate — cash')?.textContent).toBe('▲ 2.8 pts vs Jun')
    expect(delta('Savings rate — cash')?.className).toContain('stat-delta-positive')
    // $6,000.00 both months.
    expect(delta('Net pay')?.textContent).toBe('same as Jun')
    expect(delta('Net pay')?.className).toContain('stat-delta-neutral')
    expect(screen.getByText('Savings rate — cash').closest('.kpi-row')?.className).toBe('kpi-row kpi-row-steady metric-strip')
  })

  it('says a month with nothing before it has nothing to compare', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(matrixFixture({ default_month: '2026-06-01', review_state: ['closed', 'in_progress'] }))
    renderPage()
    await screen.findByText('Where Jun 2026 went')
    const delta = (label: string) => within(document.querySelector('.kpi-row') as HTMLElement).getByText(label).closest('.stat-tile')?.querySelector('.stat-delta')
    expect(delta('Savings rate — cash')?.textContent).toBe('No May to compare')
    expect(delta('Net pay')?.textContent).toBe('No May to compare')
  })

  // The glyph carries the direction and the tone the judgement, so the figure is unsigned — "▼ -$859"
  // said it twice (2026-09-25 polish review).
  it('prints the net-pay change in whole dollars, unsigned beside its glyph, and toned', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(matrixFixture({ net_pay: ['6000.00', '5141.25'], savings_rate: ['0.541666667', '0.5'] }))
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    const delta = (label: string) => within(document.querySelector('.kpi-row') as HTMLElement).getByText(label).closest('.stat-tile')?.querySelector('.stat-delta')
    expect(delta('Net pay')?.textContent).toBe('▼ $859 vs Jun')
    expect(delta('Net pay')?.className).toContain('stat-delta-negative')
    expect(delta('Savings rate — cash')?.textContent).toBe('▼ 4.2 pts vs Jun')
  })

  // The server's comparability (matrix.eligible_savings): a month the review has not closed, or a
  // pay-only month's 100%, is not a savings rate to measure against (2026-09-25 polish review).
  it('does not compare the savings rate with a month the server calls ineligible', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(matrixFixture({ eligible_savings: [false, true] }))
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    const delta = (label: string) => within(document.querySelector('.kpi-row') as HTMLElement).getByText(label).closest('.stat-tile')?.querySelector('.stat-delta')
    expect(delta('Savings rate — cash')?.textContent).toBe('No Jun to compare')
    expect(delta('Savings rate — cash')?.className).toContain('stat-delta-neutral')
    // Take-home is a figure either way: June's is still the one to compare with.
    expect(delta('Net pay')?.textContent).toBe('same as Jun')
  })

  it('says what is missing when this month has no rate of its own — none entered, or a $0 take-home', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(matrixFixture({ net_pay: ['6000.00', null], savings_rate: ['0.541666667', null] }))
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    const delta = (label: string) => within(document.querySelector('.kpi-row') as HTMLElement).getByText(label).closest('.stat-tile')?.querySelector('.stat-delta')
    expect(delta('Savings rate — cash')?.textContent).toBe('no take-home entered')
    expect(delta('Net pay')?.textContent).toBe('no take-home entered')
    cleanup()
    clearSnapshots()
    // An ENTERED $0 is a figure, not an absence: the rate is undefined on it, the pay compares.
    vi.mocked(fetchMatrix).mockResolvedValue(matrixFixture({ net_pay: ['6000.00', '0.00'], savings_rate: ['0.541666667', null] }))
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    expect(delta('Savings rate — cash')?.textContent).toBe('$0 take-home')
    expect(delta('Net pay')?.textContent).toBe('▼ $6,000 vs Jun')
  })

  // Tax and transfers only when there were any (2026-09-25 polish review: "tax $0 · transfers $0" in
  // every month read as noise); whole dollars.
  it('names only the outflows the month had', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(matrixFixture({ tax_total: ['0.00', '5044.00'], transfer_total: ['1200.00', '0.00'] }))
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    const living = () => screen.getByText(/^Living spending — /).closest('.stat-tile')?.querySelector('.stat-delta')?.textContent
    expect(living()).toBe('tax $5,044')
    cleanup()
    clearSnapshots()
    vi.mocked(fetchMatrix).mockResolvedValue(matrixFixture({ tax_total: ['0.00', '5044.00'], transfer_total: ['0.00', '1200.00'] }))
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    expect(living()).toBe('tax $5,044 · transfers $1,200')
  })

  it('uses the server comparison window and counts eligible months instead of averaging the displayed history', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(matrixFixture({ comparison_average: [null, '1234.56'], comparison_count: [0, 4] }))
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    expect(tileValue('Previous 12 months')).toBe('$1,234.56')
    expect(screen.getByText('4 eligible months')).toBeTruthy()
    cleanup()
    clearSnapshots()
    // One is a month, not "1 eligible months" (the first month of the history reads so).
    vi.mocked(fetchMatrix).mockResolvedValue(matrixFixture({ comparison_average: [null, '1234.56'], comparison_count: [0, 1] }))
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    expect(screen.getByText('1 eligible month')).toBeTruthy()
  })

  it('keeps a measured zero visible and does not substitute all-category totals for unavailable living spending', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(matrixFixture({ living_total: ['0.00', '0.00'] }))
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    expect(tileValue('Living spending — Jul 2026')).toBe('$0.00')
    cleanup()
    clearSnapshots()
    vi.mocked(fetchMatrix).mockResolvedValue(matrixFixture({ living_total: undefined }))
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    expect(tileValue('Living spending — Jul 2026')).toBe('—')
  })
})

// ── Shell scope (2026-09-03 shell spec §5–§7) ─────────────────────────────────────────────
// The page keeps no header of its own: the ribbon and the range chips are the frame's
// sticky scope row, and the month drill is a scope key rather than a private param.
describe('SpendingPage — shell scope', () => {
  it('drills a month from the ribbon into ?month=YYYY-MM and shows that month\u2019s breakdown', async () => {
    renderPage('/spending')
    await screen.findByText('Spending')
    fireEvent.click(await screen.findByRole('button', { name: /^Jul 2026/ }))
    expect(screen.getByTestId('location').textContent).toContain('month=2026-07')
    expect(await screen.findByText(/Jul 2026 breakdown/)).toBeTruthy()
    // W7: the donut's names ride a legend list beside it (ChartCard aside).
    const legend = screen.getByRole('list', { name: 'Jul 2026 breakdown legend' })
    expect(within(legend).getByText('Rent')).toBeTruthy()
    expect(within(legend).getByText('$2,000.00')).toBeTruthy()
    expect(within(legend).getByText('77.5%')).toBeTruthy()
    expect(within(legend).getByText('22.5%')).toBeTruthy()
    expect(within(legend).getAllByRole('listitem')).toHaveLength(2) // Fun is $0.00 in July: not a slice
    fireEvent.click(screen.getByRole('button', { name: 'All months' }))
    expect(screen.getByTestId('location').textContent).not.toContain('month=')
  })

  it('accepts a legacy ?month=YYYY-MM-01 link (Overview\u2019s deep link) and normalizes it', async () => {
    renderPage('/spending?month=2026-07-01')
    expect(await screen.findByText(/Jul 2026 breakdown/)).toBeTruthy()
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toContain('month=2026-07'),
    )
    expect(screen.getByTestId('location').textContent).not.toContain('2026-07-01')
  })

  it('takes the range from the scope row and renders no chips of its own', async () => {
    renderPage('/spending?range=ytd')
    await screen.findByText('Spending')
    expect(screen.getByRole('button', { name: 'YTD' }).getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelectorAll('[aria-label="Time range"]')).toHaveLength(1)
    expect(document.querySelector('.page-header')).toBeNull()
  })

  it('prints each month\u2019s total on its ribbon chip', async () => {
    renderPage('/spending')
    // The ribbon names its living-only figure rather than an all-category total.
    expect(
      await screen.findByRole('button', { name: /^Jul 2026 — \$2,580\.00 living — / }),
    ).toBeTruthy()
  })

  // L5 (2026-09-13 audit): All / 1Y / YTD stayed in the sticky row on views that ignore them.
  it('hides the range chips on Budgets and History and shows them on Overview and Trends', async () => {
    renderPage()
    await screen.findByText('Where Jul 2026 went')
    expect(document.querySelectorAll('[aria-label="Time range"]')).toHaveLength(1)
    await openView('Budgets')
    expect(document.querySelectorAll('[aria-label="Time range"]')).toHaveLength(0)
    await openView('History')
    expect(document.querySelectorAll('[aria-label="Time range"]')).toHaveLength(0)
    await openView('Trends')
    expect(document.querySelectorAll('[aria-label="Time range"]')).toHaveLength(1)
  })
})

describe('SpendingPage — the ribbon\u2019s edit link', () => {
  it('points the wizard at the drilled month in the wizard\u2019s own grammar', async () => {
    renderPage('/spending?month=2026-06')
    await screen.findByText(/Jun 2026 breakdown/)
    const edit = await screen.findByRole('link', { name: 'Edit Jun 2026 in the wizard' })
    expect(edit.getAttribute('href')).toBe('/update?month=2026-06-01&step=spending')
  })
})

// 2026-09-23 spec §T8: with nothing picked the page shows its last complete month, so Edit opens
// THAT month and "Back to last complete month" appears only away from it; on the Budgets view the
// default is the month the Budget card resolved.
describe('SpendingPage — the ribbon names the page\u2019s default month (2026-09-23 spec §T8)', () => {
  it('edits the last complete month when nothing is picked, and offers the way back to it', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(matrixFixture({ default_month: '2026-06-01' }))
    renderPage('/spending')
    const edit = await screen.findByRole('link', { name: 'Edit Jun 2026 in the wizard' })
    expect(edit.getAttribute('href')).toBe('/update?month=2026-06-01&step=spending')
    expect(screen.queryByRole('button', { name: 'Back to last complete month' })).toBeNull()
    cleanup()
    renderPage('/spending?month=2026-07')
    fireEvent.click(await screen.findByRole('button', { name: 'Back to last complete month' }))
    await waitFor(() => expect(screen.getByTestId('location').textContent).not.toContain('month='))
  })

  // Code review minor 2: a book with no complete month yet (default_month null) has no month to go
  // back to — the way back from a pick is "Back to latest", the page as it opens.
  it('offers "Back to latest" from a pick when there is no last complete month yet', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(matrixFixture({ default_month: null }))
    renderPage('/spending?month=2026-07')
    const back = await screen.findByRole('button', { name: 'Back to latest' })
    expect(screen.queryByRole('button', { name: 'Back to last complete month' })).toBeNull()
    fireEvent.click(back)
    await waitFor(() => expect(screen.getByTestId('location').textContent).not.toContain('month='))
  })

  it('on the Budgets view, compares with the month the Budget card resolved', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(
      matrixFixture({
        default_month: '2026-06-01',
        series: [
          { category_id: 1, values: ['2000.00', '2000.00'], budgets: [null, '2100.00'] },
          { category_id: 2, values: ['600.00', '580.00'], budgets: [null, '550.00'] },
          { category_id: 3, values: ['150.00', '0.00'], budgets: [null, null] },
        ],
        total_budget: [null, '2650.00'],
      }),
    )
    renderPage('/spending?section=budgets')
    // The card opens where the budgets are — July — and Edit follows the card, not June.
    expect(await screen.findByRole('heading', { name: /^Budgets — Jul 2026/ })).toBeTruthy()
    const edit = await screen.findByRole('link', { name: 'Edit Jul 2026 in the wizard' })
    expect(edit.getAttribute('href')).toBe('/update?month=2026-07-01&step=spending')
    expect(screen.getByRole('link', { name: 'Enter Jul 2026 spending' }).getAttribute('href')).toBe(edit.getAttribute('href'))
  })

  // Spec review I1: the card reported the month ON SCREEN, so with any month picked the default
  // equalled the pick and "Back to latest" never appeared. The default is where the card opens.
  it('on the Budgets view with a month picked, offers the way back to the card’s own month', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(
      matrixFixture({
        default_month: '2026-06-01',
        series: [
          { category_id: 1, values: ['2000.00', '2000.00'], budgets: [null, '2100.00'] },
          { category_id: 2, values: ['600.00', '580.00'], budgets: [null, '550.00'] },
          { category_id: 3, values: ['150.00', '0.00'], budgets: [null, null] },
        ],
        total_budget: [null, '2650.00'],
      }),
    )
    renderPage('/spending?section=budgets&month=2026-06')
    // The pick wins on screen, and Edit opens it…
    expect(await screen.findByRole('heading', { name: /^Budgets — Jun 2026/ })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Edit Jun 2026 in the wizard' })).toBeTruthy()
    // …while the way back goes to where the card opens with nothing picked: July.
    fireEvent.click(await screen.findByRole('button', { name: 'Back to latest' }))
    await waitFor(() => expect(screen.getByTestId('location').textContent).not.toContain('month='))
    expect(await screen.findByRole('heading', { name: /^Budgets — Jul 2026/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Back to latest' })).toBeNull()
    // Picking the card's own month leaves nowhere to go back to.
    cleanup()
    renderPage('/spending?section=budgets&month=2026-07')
    expect(await screen.findByRole('heading', { name: /^Budgets — Jul 2026/ })).toBeTruthy()
    await screen.findByRole('link', { name: 'Edit Jul 2026 in the wizard' })
    expect(screen.queryByRole('button', { name: 'Back to latest' })).toBeNull()
  })

  // Spec re-check R1: in a book with NO budget in any month the card opens on the page's resting
  // month (the last complete one) — the pick must never stand in for it, or Back never appears.
  it('on the Budgets view of a book with no budgets, a picked month still offers the way back', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(matrixFixture({ default_month: '2026-07-01' }))
    renderPage('/spending?section=budgets&month=2026-06')
    expect(await screen.findByRole('heading', { name: /^Budgets — Jun 2026/ })).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'Back to latest' }))
    await waitFor(() => expect(screen.getByTestId('location').textContent).not.toContain('month='))
    expect(await screen.findByRole('heading', { name: /^Budgets — Jul 2026/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Back to latest' })).toBeNull()
  })
})

describe('SpendingPage — the honest rollup (spec §1/§2)', () => {
  // Three kinds on one page: rent is living, the April tax bill is not spend at all, and a
  // brokerage transfer is money that stayed the household's.
  const withKinds = () =>
    matrixFixture({
      categories: [
        { id: 1, name: 'Rent', slug: 'rent', sort_order: 0, is_active: true, kind: 'living' },
        { id: 2, name: 'Taxes', slug: 'taxes', sort_order: 1, is_active: true, kind: 'tax' },
        { id: 3, name: 'Investments', slug: 'investments', sort_order: 2, is_active: true, kind: 'transfer' },
      ],
    })

  const rollup = () =>
    screen.getByRole('heading', { name: /Yearly rollups/ }).closest('.card') as HTMLElement

  it('breaks the year into living, tax and transfers, with both rates over the matched months', async () => {
    renderPage()
    await openView('History')
    await screen.findByRole('heading', { name: /Yearly rollups/ })
    const box = within(rollup()).getByRole('region', { name: 'Yearly rollups' })
    expect(box.tabIndex).toBe(0)
    expect(box.classList.contains('table-scroll')).toBe(true)
    expect(box.querySelector('thead .col-identity')?.textContent).toBe('Category')
    const totals = within(box).getByRole('rowgroup', { name: 'Annual totals and savings' })
    expect(totals.querySelectorAll('tr > .col-identity')).toHaveLength(8)
    const row = (label: string) => within(totals).getByText(label).closest('tr')
    expect(row('Living spend')?.textContent).toContain('$4,000.00')
    expect(row('Tax paid')?.textContent).toContain('$1,180.00')
    expect(row('Transfers')?.textContent).toContain('$150.00')
    expect(row('Net pay')?.textContent).toContain('$12,000.00')
    expect(row('Savings rate — total')?.textContent).toContain('63.0%')
    expect(row('Savings rate — cash')?.textContent).toContain('56.8%')
    // The window every figure above was computed over — named, not implied.
    expect(row('Months matched')?.textContent).toContain('7')
  })

  it('badges every non-living category so its exclusion is visible, never silent', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(withKinds())
    renderPage()
    await openView('History')
    await screen.findByRole('heading', { name: /Yearly rollups/ })
    expect(within(rollup()).getByText('Taxes').closest('tr')?.textContent).toContain('tax')
    expect(within(rollup()).getByText('Investments').closest('tr')?.textContent).toContain(
      'transfer',
    )
    // Living is the norm — badging it would make the exception invisible again.
    expect(within(rollup()).getByText('Rent').closest('tr')?.querySelector('.badge')).toBeNull()
  })

  it('names the non-living categories under the heatmap too', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(withKinds())
    renderPage()
    await openView('History')
    await screen.findByRole('heading', { name: /Month × category heatmap/ })
    expect(
      screen.getByText(/Not living spend: Taxes \(tax\) · Investments \(transfer\)/),
    ).toBeTruthy()
  })

  it('says nothing under the heatmap when every category is living', async () => {
    renderPage()
    await openView('History')
    await screen.findByRole('heading', { name: /Month × category heatmap/ })
    expect(screen.queryByText(/Not living spend/)).toBeNull()
  })
})

// ── Independent feeds (2026-09-09 audit item 10) ─────────────────────────────────────────
// The matrix and the yearly rollup used to ride one Promise.all whose catch stored the raw
// server detail, so a 500 on the rollup blanked the whole page down to the word "boom".
describe('SpendingPage — one failed feed never blanks the page', () => {
  it('keeps the charts up when the yearly rollup fails, banners it and drops the table', async () => {
    vi.mocked(fetchYearly).mockRejectedValue(new ApiError('boom', 500))
    renderPage()
    // The matrix answered, so everything IT draws is still on screen.
    expect((await screen.findAllByTestId('echart')).length).toBeGreaterThan(0)

    const banner = screen.getByRole('alert')
    expect(banner.textContent).toContain(
      "Couldn't load the yearly rollup — the server had a problem (HTTP 500)",
    )
    expect(within(banner).getByRole('button', { name: 'Retry the yearly rollup' })).toBeTruthy()
    // The one card that reads off the rollup goes quiet rather than empty-columned …
    expect(screen.queryByText('Yearly rollups')).toBeNull()
    // … and the server's own words never reach the page.
    expect(screen.queryByText('boom')).toBeNull()
  })

  it('restores the table when Retry answers with the very same pair', async () => {
    vi.mocked(fetchYearly).mockRejectedValueOnce(new ApiError('boom', 500))
    renderPage()
    const banner = await screen.findByRole('alert')
    fireEvent.click(within(banner).getByRole('button', { name: 'Retry the yearly rollup' }))
    // The identical-payload skip must not strand the table hidden behind a payload that
    // equals the one the failed load never got to show.
    await openView('History')
    expect(await screen.findByText('Yearly rollups')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    // …and the feed that never failed was left alone: re-fetching it would repaint charts
    // that are already right.
    expect(fetchMatrix).toHaveBeenCalledTimes(1)
  })

  it('names the page in the frame alert when the matrix fails', async () => {
    vi.mocked(fetchMatrix).mockRejectedValue(new ApiError('boom', 500))
    renderPage()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(
      "Couldn't load spending — the server had a problem (HTTP 500)",
    )
    expect(screen.queryByText('boom')).toBeNull()
  })
})

// 2026-09-23 spec §B5: the Budgets view read the page's focus month (the latest reviewed one)
// and called a book whose budgets start the month after "No budgets yet".
describe('SpendingPage — the Budgets view opens where the budgets are', () => {
  function budgetedFromJuly(): SpendingMatrix {
    return matrixFixture({
      // The page's own focus month is June; the budgets start in July.
      default_month: '2026-06-01',
      series: [
        { category_id: 1, values: ['2000.00', '2000.00'], budgets: [null, '2100.00'] },
        { category_id: 2, values: ['600.00', '580.00'], budgets: [null, '550.00'] },
        { category_id: 3, values: ['150.00', '0.00'], budgets: [null, null] },
      ],
      total_budget: [null, '2650.00'],
    })
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-20T12:00:00'))
    vi.mocked(fetchMatrix).mockResolvedValue(budgetedFromJuly())
  })
  afterEach(() => vi.useRealTimers())

  it('opens on the month the budgets are in force when the URL names none', async () => {
    renderPage('/spending?section=budgets')
    expect(await screen.findByRole('heading', { name: /Budgets — Jul 2026/ })).toBeTruthy()
    expect(screen.getByRole('meter', { name: 'Rent spend vs budget' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Start from my averages' })).toBeNull()
    // Nothing was written into the URL: the Overview view keeps its own focus month.
    expect(screen.getByTestId('location').textContent).not.toContain('month=')
  })

  it('a month named in the URL wins, says where the budgets are, and View moves the URL there', async () => {
    renderPage('/spending?section=budgets&month=2026-06')
    expect(
      await screen.findByText('No budgets in force for Jun 2026 — your 2 budgets start Jul 2026.'),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Start from my averages' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'View Jul 2026' }))
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toContain('month=2026-07'),
    )
    expect(await screen.findByRole('heading', { name: /Budgets — Jul 2026/ })).toBeTruthy()
  })
})

// 2026-09-23 spec §T12: on Aug 3 July has ended with its spending saved during it — partly
// entered. The page draws it so from the coverage its scope row already fetched (no second
// /coverage request), and says which kind of partial the axis mark is.
describe('SpendingPage — a partly entered month (2026-09-23 spec §T12)', () => {
  beforeEach(() => {
    setServerToday('2026-08-03')
    vi.mocked(fetchCoverage).mockResolvedValue({
      balances: ['2026-06-01', '2026-07-01', '2026-08-01'],
      spending: ['2026-06-01', '2026-07-01'],
      net_pay: ['2026-06-01', '2026-07-01'],
      time: timeStatus('2026-08-03', { flows_due: [flowsPart('2026-07-01', { spending: 'partial', take_home_entered: true })] }),
    })
  })

  it('footnotes the month under the bars from the scope row’s one coverage fetch', async () => {
    renderPage()
    expect(await screen.findByText('* Spending partly entered')).toBeTruthy()
    expect(screen.queryByText('* Month in progress')).toBeNull()
    expect(vi.mocked(fetchCoverage)).toHaveBeenCalledTimes(1)
  })

  it('footnotes it under the heatmap too', async () => {
    renderPage('/spending?section=history')
    expect(await screen.findByText('* Spending partly entered')).toBeTruthy()
  })

  it('reads it as partly entered on the Budgets view, never as a complete month under budget', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(
      matrixFixture({
        series: [
          { category_id: 1, values: ['2000.00', '2000.00'], budgets: ['2100.00', '2100.00'] },
          { category_id: 2, values: ['600.00', '580.00'], budgets: ['550.00', '550.00'] },
          { category_id: 3, values: ['150.00', '0.00'], budgets: [null, null] },
        ],
        total_budget: ['2650.00', '2650.00'],
      }),
    )
    renderPage('/spending?section=budgets')
    expect(await screen.findByRole('heading', { name: /^Budgets — Jul 2026 Partly entered/ })).toBeTruthy()
    expect(
      await screen.findByText(/over so far in Jul 2026 — its spending is partly entered \(due by Aug 15\)$/),
    ).toBeTruthy()
  })
})

it('ranks even a flat category against its budget and opens the selected history', async () => {
  const m = matrixFixture()
  m.series[0].budgets[1] = '1900.00'
  vi.mocked(fetchMatrix).mockResolvedValue(m)
  renderPage()
  await openView('Trends')
  await screen.findByRole('heading', { name: 'Category changes' })
  expect(document.querySelector('button.change-row')?.textContent).toContain('Fun')
  fireEvent.click(screen.getByRole('button', { name: 'vs budget' }))
  expect(document.querySelectorAll('button.change-row')).toHaveLength(1)
  const rent = document.querySelector('button.change-row')!
  expect(rent.textContent).toContain('+$100.00')
  fireEvent.click(rent)
  expect(screen.getByRole('button', { name: 'Rent', pressed: true })).toBeTruthy()
})

describe('SpendingPage — tile trends', () => {
  // Four made-up months; the server's default is June, so July (in progress) is not drawn.
  const four = <T,>(a: T, b: T, c: T, d: T) => [a, b, c, d]
  const fourMonths = () =>
    matrixFixture({
      months: ['2026-04-01', '2026-05-01', '2026-06-01', '2026-07-01'],
      series: [
        { category_id: 1, values: four('2000.00', '2000.00', '2000.00', '2000.00'), budgets: four(null, null, null, null) },
        { category_id: 2, values: four('500.00', '700.00', '600.00', '580.00'), budgets: four(null, null, null, null) },
        { category_id: 3, values: four('100.00', '0.00', '150.00', '0.00'), budgets: four(null, null, null, null) },
      ],
      totals: four('2600.00', '2700.00', '2750.00', '2580.00'),
      living_total: four('2600.00', '2700.00', '2750.00', '2580.00'),
      tax_total: four('0.00', '0.00', '0.00', '0.00'), transfer_total: four('0.00', '0.00', '0.00', '0.00'),
      cash_outflow: four('2600.00', '2700.00', '2750.00', '2580.00'),
      comparison_average: four(null, '2600.00', '2650.00', '2683.33'), comparison_count: four(0, 1, 2, 3),
      net_pay: four('5600.00', '5800.00', '6000.00', '6000.00'),
      savings_rate: four('0.5', '0.53', '0.54', '0.57'),
      four_pct_rule: four(null, null, null, null),
      total_budget: four(null, null, null, null),
      default_month: '2026-06-01',
      review_state: ['closed', 'closed', 'closed', 'in_progress'],
    })

  it('draws living spending and net pay as bars through the viewed month', async () => {
    vi.mocked(fetchMatrix).mockResolvedValue(fourMonths())
    renderPage()
    await screen.findByText('Where Jun 2026 went')
    const bars = (label: string) => within(document.querySelector('.kpi-row') as HTMLElement).getByText(label).closest('.stat-tile')?.querySelectorAll('.stat-trend-bar') ?? []
    expect(bars('Living spending — Jun 2026')).toHaveLength(3)
    expect(bars('Net pay')).toHaveLength(3)
    // A rate and an average are not money per month: no trend.
    expect(screen.getByText('Previous 12 months').closest('.stat-tile')?.querySelector('.stat-trend')).toBeNull()
  })
})

// 2026-12-16 secondary tabs spec §5: the Budgets tab says how many budgeted categories are over in
// the month the card shows — counted by the page from its own matrix, by the card's own rule, with
// the card's pin after a write.
describe('SpendingPage — the Budgets tab’s badge (2026-12-16 secondary tabs §5)', () => {
  // July has ended; Groceries (580 against 550) is over, Rent (2000 against 2100) is not.
  const budgeted = () => matrixFixture({
    series: [
      { category_id: 1, values: ['2000.00', '2000.00'], budgets: ['2100.00', '2100.00'] },
      { category_id: 2, values: ['600.00', '580.00'], budgets: ['550.00', '550.00'] },
      { category_id: 3, values: ['150.00', '0.00'], budgets: [null, null] },
    ],
    total_budget: ['2650.00', '2650.00'],
  })
  const coverageWith = (spending: 'complete' | 'missing') => ({
    balances: ['2026-06-01', '2026-07-01', '2026-08-01'],
    spending: spending === 'missing' ? ['2026-06-01'] : ['2026-06-01', '2026-07-01'],
    net_pay: ['2026-06-01', '2026-07-01'],
    time: timeStatus('2026-08-20', { flows_due: spending === 'missing' ? [flowsPart('2026-07-01', { spending: 'missing', take_home_entered: true })] : [] }),
  })
  const badge = () => document.querySelector('.local-section-badge')
  beforeEach(() => {
    setServerToday('2026-08-20')
    vi.mocked(fetchMatrix).mockResolvedValue(budgeted())
  })

  it('shows "N over" on Budgets before the card mounts, heard as the tab’s description, and keeps it once the card is open', async () => {
    vi.mocked(fetchCoverage).mockResolvedValue(coverageWith('complete'))
    renderPage()
    const tab = await screen.findByRole('tab', { name: 'Budgets', description: '1 budgeted category over in Jul 2026' })
    expect(tab.querySelector('.local-section-badge')?.textContent).toBe('1 over')
    expect(tab.querySelector('.local-section-badge')?.getAttribute('data-tone')).toBe('warn')
    await openView('Budgets')
    expect(await screen.findByText('1 of 2 budgeted categories over in Jul 2026')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Budgets', description: '1 budgeted category over in Jul 2026' })).toBe(tab)
  })

  it('shows no badge while the month’s spending is not entered, or when nothing is over', async () => {
    vi.mocked(fetchCoverage).mockResolvedValue(coverageWith('missing'))
    renderPage('/spending?section=budgets')
    expect(await screen.findByText(/Jul 2026 spending is not entered yet/)).toBeTruthy()
    expect(badge()).toBeNull()
    cleanup()
    clearSnapshots()
    vi.mocked(fetchCoverage).mockResolvedValue(coverageWith('complete'))
    renderPage('/spending?section=budgets&month=2026-06')
    // June: Groceries 600 against 550 is over — the picked month is the one counted.
    await screen.findByRole('tab', { name: 'Budgets', description: '1 budgeted category over in Jun 2026' })
    const under = budgeted()
    under.series[1].values = ['500.00', '500.00']
    vi.mocked(fetchMatrix).mockResolvedValue(under)
    cleanup()
    clearSnapshots()
    renderPage('/spending?section=budgets')
    expect(await screen.findByText('0 of 2 budgeted categories over in Jul 2026')).toBeTruthy()
    await waitFor(() => expect(badge()).toBeNull())
  })

  it('shows no badge while the coverage that says whether the month is entered is still loading', async () => {
    vi.mocked(fetchCoverage).mockReturnValue(new Promise(() => {}))
    renderPage('/spending?section=budgets')
    expect(await screen.findByText('1 of 2 budgeted categories over in Jul 2026')).toBeTruthy()
    expect(badge()).toBeNull()
  })

  it('follows the month a budget write pinned the card to, not where the budgets now open', async () => {
    // June is the page's own month and no budget exists yet: the card opens on June and seeds it.
    // The seed makes July budgeted too, where the card would open now; the pin keeps it on June.
    const blank = matrixFixture({ default_month: '2026-06-01' })
    const seededBook = matrixFixture({
      default_month: '2026-06-01',
      series: [
        { category_id: 1, values: ['2000.00', '2000.00'], budgets: ['2100.00', '2100.00'] },
        { category_id: 2, values: ['600.00', '580.00'], budgets: ['550.00', '590.00'] },
        { category_id: 3, values: ['150.00', '0.00'], budgets: [null, null] },
      ],
      total_budget: ['2650.00', '2690.00'],
    })
    vi.mocked(fetchCoverage).mockResolvedValue(coverageWith('complete'))
    vi.mocked(fetchMatrix).mockResolvedValueOnce(blank).mockResolvedValue(seededBook)
    vi.mocked(fetchBudgetSuggestions).mockResolvedValue({
      window: { from: '2025-06-01', to: '2026-05-01', months: 12 },
      suggestions: [
        { category_id: 1, profile: 'fixed', months: 12, mean: '2100.00', median: '2100.00', latest: '2100.00', latest_month: '2026-05-01', cv: '0.0100', seed: '2100.00', skip_reason: null },
      ],
    })
    vi.mocked(seedBudgets).mockResolvedValue({
      effective_month: '2026-06-01', window: { from: '2025-06-01', to: '2026-05-01', months: 12 },
      written: [{ category_id: 1, amount: '2100.00' }], skipped: [], batch_id: 'seed-batch',
    })
    renderPage('/spending?section=budgets')
    const seed = (await screen.findByRole('button', { name: 'Start from my averages' })) as HTMLButtonElement
    await waitFor(() => expect(seed.disabled).toBe(false))
    expect(badge()).toBeNull()
    fireEvent.click(seed)
    await waitFor(() => expect(vi.mocked(fetchMatrix)).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('1 of 2 budgeted categories over in Jun 2026')).toBeTruthy()
    // Unpinned, July (580 against 590) would read nothing over.
    await screen.findByRole('tab', { name: 'Budgets', description: '1 budgeted category over in Jun 2026' })
  })
})

// The fifth view (spending-from-transactions spec §12): the month's bank transactions, placed where they
// go. Invented merchants and figures only.
describe('SpendingPage — the Transactions view', () => {
  const fetched = vi.mocked(fetchBankTransactions)
  const location = () => new URL(screen.getByTestId('location').textContent ?? '', 'http://localhost')
  const lastQuery = () => fetched.mock.calls.at(-1)?.[0]
  const stepper = () => screen.getByRole('group', { name: 'Month' })

  beforeEach(() => {
    setServerToday('2026-12-17')
    fetched.mockResolvedValue(transactionsPage([txn()], { month: '2026-11-01', first_month: '2026-10-01', last_month: '2026-11-01' }))
  })
  afterEach(() => resetServerTodayForTests())

  it('comes after History', async () => {
    renderPage('/spending?section=transactions')
    await screen.findByText('Example Market')
    expect(screen.getByRole('tab', { name: 'Transactions' }).getAttribute('aria-selected')).toBe('true')
  })

  it('opens on the newest month the server names, without writing it into the address', async () => {
    renderPage('/spending?section=transactions')
    await screen.findByText('Example Market')
    expect(fetched.mock.calls[0][0]).toEqual({ limit: 1 })
    expect(lastQuery()).toMatchObject({ month: '2026-11-01', state: 'all' })
    expect(within(stepper()).getByText('November 2026')).toBeTruthy()
    expect(location().searchParams.get('month')).toBeNull()
    // The month's amounts are still the Monthly update's.
    expect(screen.getByText(/Placing transactions saves no amount\. November’s spending is entered and saved in the Monthly update\./)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open November’s monthly update →' }).getAttribute('href'))
      .toBe('/update?month=2026-11-01&step=spending')
    expect(screen.getByRole('button', { name: 'Add a transaction' })).toBeTruthy()
    // The month ribbon is the other views' control: here the stepper is.
    expect(screen.queryByRole('button', { name: /^Jul 2026/ })).toBeNull()
  })

  it('steps between the first and last months that have a transaction, quiet at each bound', async () => {
    renderPage('/spending?section=transactions')
    await screen.findByText('Example Market')
    const previous = () => within(stepper()).getByRole('button', { name: 'Previous month' })
    const next = () => within(stepper()).getByRole('button', { name: 'Next month' })
    expect(next().getAttribute('aria-disabled')).toBe('true')
    expect(previous().getAttribute('aria-disabled')).not.toBe('true')
    fireEvent.click(next())
    expect(location().searchParams.get('month')).toBeNull()
    fireEvent.click(previous())
    await waitFor(() => expect(location().searchParams.get('month')).toBe('2026-10'))
    await waitFor(() => expect(lastQuery()).toMatchObject({ month: '2026-10-01' }))
    expect(within(stepper()).getByText('October 2026')).toBeTruthy()
    expect(previous().getAttribute('aria-disabled')).toBe('true')
    expect(next().getAttribute('aria-disabled')).not.toBe('true')
  })

  it('reads month, state and category from the address and writes them back', async () => {
    renderPage('/spending?section=transactions&month=2026-11-01&state=unplaced&category=2')
    await screen.findByText('Example Market')
    // A month in the address needs no probe for the newest one.
    expect(fetched.mock.calls.every(([query]) => query?.month === '2026-11-01')).toBe(true)
    expect(lastQuery()).toMatchObject({ month: '2026-11-01', state: 'unplaced', categoryId: 2 })
    expect(screen.getByRole('button', { name: /^To place/ }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: /^Counted/ }))
    await waitFor(() => expect(location().searchParams.get('state')).toBe('counted'))
    fireEvent.click(screen.getByRole('button', { name: /^All/ }))
    await waitFor(() => expect(location().searchParams.get('state')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Remove the Groceries filter' }))
    await waitFor(() => expect(location().searchParams.get('category')).toBeNull())
    await waitFor(() => expect(lastQuery()).not.toHaveProperty('categoryId'))
    expect(location().searchParams.get('month')).toBe('2026-11')
  })

  it.each([
    ['empty', ''],
    ['zero', '0'],
    ['written with an exponent', '1e3'],
    ['padded with spaces', '%204%20'],
    ['negative', '-4'],
    ['fractional', '4.5'],
  ])('ignores a category that is %s', async (_, raw) => {
    renderPage(`/spending?section=transactions&month=2026-11&category=${raw}`)
    await screen.findByText('Example Market')
    expect(fetched.mock.calls.every(([query]) => query === undefined || !('categoryId' in query))).toBe(true)
    expect(screen.queryByRole('button', { name: /^Remove the .* filter$/ })).toBeNull()
  })

  it('ignores a state the list does not know', async () => {
    renderPage('/spending?section=transactions&month=2026-11&state=sideways')
    await screen.findByText('Example Market')
    expect(lastQuery()).toMatchObject({ state: 'all' })
  })

  it('says when no linked account shares its transactions, with no stepper and a way to Connections', async () => {
    fetched.mockResolvedValue(transactionsPage([], { month: '2026-12-01', first_month: null, last_month: null, total: 0,
      counts: { all: 0, unplaced: 0, not_counted: 0, counted: 0 } }))
    renderPage('/spending?section=transactions')
    expect(await screen.findByText('No linked account shares its transactions yet.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open Connections' }).getAttribute('href')).toBe('/connections')
    expect(screen.queryByRole('group', { name: 'Month' })).toBeNull()
    expect(fetched).toHaveBeenCalledTimes(1)
  })

  it('says the same for a month in the address when nothing is stored at all', async () => {
    fetched.mockResolvedValue(transactionsPage([], { month: '2026-11-01', first_month: null, last_month: null, total: 0,
      counts: { all: 0, unplaced: 0, not_counted: 0, counted: 0 } }))
    renderPage('/spending?section=transactions&month=2026-11')
    expect(await screen.findByText('No linked account shares its transactions yet.')).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Month' })).toBeNull()
  })

  it('reads the probe again from its banner when it fails', async () => {
    fetched.mockRejectedValueOnce(new ApiError('', 503))
    renderPage('/spending?section=transactions')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain("Couldn't load the transactions")
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Example Market')).toBeTruthy()
  })

  it('stands one ghost card while the page loads', () => {
    vi.mocked(fetchMatrix).mockReturnValue(new Promise(() => {}))
    vi.mocked(fetchYearly).mockReturnValue(new Promise(() => {}))
    renderPage('/spending?section=transactions')
    expect(document.querySelectorAll('.page-skeleton .skeleton-body')).toHaveLength(1)
  })

  it('asks nothing of the transactions until the view is opened, and nothing once it is left', async () => {
    renderPage('/spending')
    await screen.findByText('Where Jul 2026 went')
    expect(fetched).not.toHaveBeenCalled()
    await openView('Transactions')
    await screen.findByText('Example Market')
    await openView('Overview')
    const asked = fetched.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: /^Jun 2026/ }))
    await waitFor(() => expect(location().searchParams.get('month')).toBe('2026-06'))
    expect(fetched.mock.calls.length).toBe(asked)
    // Back on the view, the drilled month is the page's month, read afresh.
    await openView('Transactions')
    await waitFor(() => expect(lastQuery()).toMatchObject({ month: '2026-06-01' }))
  })
})
