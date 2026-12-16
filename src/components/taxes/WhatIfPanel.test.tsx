import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Link, MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import type {
  EsppLotOut,
  EsppLotsResponse,
  HoldingOut,
  HoldingsResponse,
  LimitsOut,
  TaxInputsOut,
  TaxSummaryOut,
  WhatIfOut,
} from '../../types/api'
import WhatIfPanel from './WhatIfPanel'
import { setServerToday } from '../../utils/productToday'

// Every request this panel makes is stubbed — the four modules it owns end to end.
vi.mock('../../api/whatif', () => ({ runWhatIf: vi.fn() }))
vi.mock('../../api/portfolio', () => ({ fetchHoldings: vi.fn() }))
vi.mock('../../api/espp', () => ({ fetchLots: vi.fn() }))
vi.mock('../../api/limits', () => ({ fetchLimits: vi.fn() }))
import { fetchLots } from '../../api/espp'
import { fetchLimits } from '../../api/limits'
import { fetchHoldings } from '../../api/portfolio'
import { runWhatIf } from '../../api/whatif'

// The Δ bar rides a real ChartCard; only the canvas underneath is stood in for, so the
// card's own chrome — the aria sentence it forwards (F11), the empty state — is exercised.
vi.mock('../EChart', async () => {
  const { createElement } = await import('react')
  return {
    default: ({ ariaLabel }: { ariaLabel?: string }) =>
      createElement('div', { 'data-testid': 'echart', 'aria-label': ariaLabel }),
  }
})

// The sandbox grammar's pin row and the hook both toast; nothing here asserts on them, but
// a real provider would have to be mounted around every render.
const toast = { success: vi.fn(), info: vi.fn(), error: vi.fn() }
vi.mock('../ToastProvider', () => ({ useToast: () => toast }))

// A promise this file settles by hand — the only way to hold two runs in flight at once and
// choose which one answers first (TaxesPage.test.tsx's).
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function holding(id: number, ticker: string, shares: string, price: string | null): HoldingOut {
  return {
    security_id: id,
    ticker,
    name: `${ticker} fund`,
    industry: null,
    holding_type: 'etf',
    is_manual_priced: false,
    shares,
    avg_cost: '50.0000',
    cost_basis: '5000.00',
    price,
    quoted_at: price === null ? null : '2026-08-20T00:00:00Z',
    price_source: price === null ? null : 'yfinance',
    day_change_pct: null,
    day_change_amount: null,
    market_value: price === null ? null : '6250.00',
    weight_pct: null,
    unrealized_gl: null,
    unrealized_gl_pct: null,
    realized_gl: '0.00',
    dividends_collected: '0.00',
    annual_dividend: null,
    annual_income: null,
    yield_pct: null,
    yoc_pct: null,
    xirr_pct: null,
    accounts: ['Taxable'],
    warnings: [],
  }
}

function holdingsFixture(): HoldingsResponse {
  return {
    as_of: '2026-08-20',
    latest_quote_at: '2026-08-20',
    totals: {
      market_value: '6250.00',
      cost_basis: '5000.00',
      unrealized_gl: '1250.00',
      unrealized_gl_pct: '0.250000',
      day_change_amount: null,
      day_change_pct: null,
      realized_gl: '0.00',
      dividends_collected: '0.00',
      annual_income: '0.00',
      unpriced_count: 1,
    },
    // VTI first: the "first held security not already in a leg" prefill is what Add sale
    // reaches for, and the second click must move on to QQQ.
    holdings: [holding(7, 'VTI', '100.0000', '62.50'), holding(9, 'QQQ', '10.0000', null)],
  }
}

function lot(id: number, purchaseDate: string, sold: boolean): EsppLotOut {
  return {
    id,
    purchase_date: purchaseDate,
    qualifying_date: '2028-02-28',
    shares: '30.0000',
    subscription_price: '100.00000',
    purchase_fmv: '120.00000',
    purchase_price: '85.00000',
    sold_date: sold ? '2026-06-01' : null,
    sold_price: sold ? '140.00000' : null,
    notes: null,
    cost_basis: '2550.00',
    market_value: '4500.00',
    gain_amount: '1950.00',
    gain_pct: '0.764706',
    qualified: false,
    days_until_qualified: sold ? null : 557,
    is_sold: sold,
  }
}

function lotsFixture(): EsppLotsResponse {
  return {
    espp_ticker: 'NVDA',
    current_price: '150.00000',
    quoted_at: '2026-08-20T00:00:00Z',
    lots: [lot(3, '2026-02-28', false), lot(4, '2025-02-28', true)],
  }
}

function summaryFixture(year: number, takeHome: string, rate: string | null): TaxSummaryOut {
  const income = { agi: '0.00', taxable_income: '0.00', tax: '0.00', effective_rate: null }
  const wage = { w2_income: '0.00', taxable_wages: '0.00', tax: '0.00', effective_rate: null }
  return {
    year,
    federal: income,
    state: income,
    medicare: wage,
    social_security: wage,
    disability: wage,
    capital_gains: {
      taxable_income: '0.00',
      gains_amount: '0.00',
      tax: '0.00',
      effective_rate: null,
    },
    totals: {
      gross_income: '500000.00',
      total_income: '500000.00',
      total_tax: '123456.78',
      take_home: takeHome,
      effective_rate: rate,
    },
    warnings: [],
  }
}

function resultFixture(overrides: Partial<WhatIfOut> = {}): WhatIfOut {
  return {
    year: 2024,
    baseline: summaryFixture(2024, '376543.22', '0.246914'),
    scenario: summaryFixture(2024, '372222.22', '0.281234'),
    delta: {
      total_tax: '4321.00',
      take_home: '-4321.00',
      federal_tax: '3000.00',
      state_tax: '1000.00',
      medicare_tax: '221.00',
      social_security_tax: '100.00',
      disability_tax: '0.00',
      capital_gains_tax: '0.00',
      effective_rate: '0.034320',
    },
    changed_inputs: [
      {
        key: 'ltcg_brokerage',
        label: 'LTCG: Brokerage Gain/Loss',
        before: '12000.00',
        after: '30500.00',
      },
    ],
    sale_details: [
      {
        security_id: 7,
        ticker: 'VTI',
        shares: '100.0000',
        price: '62.50000',
        proceeds: '6250.00',
        cost_basis: '5000.00',
        gain: '1250.00',
        term: 'long',
        warnings: [],
      },
    ],
    espp_sale_details: [],
    warnings: [],
    ...overrides,
  }
}

// Anchored: "Open what-if" / "Close what-if" — the Run button is gone (spec §10: live).
const openButton = () => screen.getByRole('button', { name: /^(Open|Close) what-if$/ }) as HTMLButtonElement
const addSale = () => screen.getByRole('button', { name: 'Add sale' }) as HTMLButtonElement
const addEsppSale = () => screen.getByRole('button', { name: 'Add ESPP sale' }) as HTMLButtonElement
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement

// A tile is found by its LABEL, then read for the two things the contract is about: the
// figure and the delta line's tone/glyph. The label is searched with getAllByText because
// the compare table below carries row labels of its own ("Effective rate" is both a tile
// and a row) — the tile is the match that sits inside one.
function tile(label: string): HTMLElement {
  const node = screen
    .getAllByText(label)
    .map((match) => match.closest('.stat-tile'))
    .find((found) => found !== null)
  if (node === undefined) throw new Error(`no stat tile labelled ${label}`)
  return node as HTMLElement
}

function Url() {
  const l = useLocation()
  return <span data-testid="url">{l.pathname + l.search}</span>
}
const url = () => screen.getByTestId('url').textContent

function limitsFixture(): LimitsOut {
  return {
    year: 2024,
    items: [
      { key: 'limit_401k_elective', label: '401(k) elective deferral', value: '23500.00' },
      { key: 'limit_415c_total', label: '415(c) total additions', value: null },
      { key: 'limit_hsa_self', label: 'HSA — self-only', value: '4300.00' },
      { key: 'limit_hsa_family', label: 'HSA — family', value: null },
      { key: 'limit_espp_423', label: 'ESPP §423 annual', value: '25000.00' },
    ],
  }
}

function mount(entry = '/taxes', props: Partial<Parameters<typeof WhatIfPanel>[0]> = {}) {
  const onApplyOverrides = vi.fn()
  const view = render(
    <MemoryRouter initialEntries={[entry]}>
      <WhatIfPanel year={2024} onApplyOverrides={onApplyOverrides} {...props} />
      <Url />
    </MemoryRouter>,
  )
  return { ...view, onApplyOverrides }
}

async function openPanel() {
  fireEvent.click(openButton())
  await waitFor(() => expect(addSale()).toBeTruthy())
}

// The legs and override rows render only once the three feeds land (holdings, lots, limits),
// and the arrival run can answer FIRST — on a loaded runner it does, and a test that waited for
// the run alone then found no form (a race that predates the 2026-09-23 override rows: main's
// own tests failed 2 runs in 18 under a six-way concurrent stress). Touch the form after this.
const formReady = () => screen.findByRole('button', { name: 'Add sale' })

// The last body runWhatIf was asked for.
const lastBody = () => vi.mocked(runWhatIf).mock.calls.at(-1)?.[0]

beforeEach(() => {
  localStorage.clear()
  vi.mocked(fetchHoldings).mockResolvedValue(holdingsFixture())
  vi.mocked(fetchLots).mockResolvedValue(lotsFixture())
  vi.mocked(fetchLimits).mockResolvedValue(limitsFixture())
  vi.mocked(runWhatIf).mockResolvedValue(resultFixture())
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('WhatIfPanel', () => {
  it('mounts CLOSED and spends no request until it is opened', () => {
    mount()
    expect(openButton().textContent).toBe('Open what-if')
    expect(openButton().getAttribute('aria-expanded')).toBe('false')
    expect(vi.mocked(fetchHoldings)).not.toHaveBeenCalled()
    expect(vi.mocked(fetchLots)).not.toHaveBeenCalled()
    expect(vi.mocked(fetchLimits)).not.toHaveBeenCalled()
    expect(vi.mocked(runWhatIf)).not.toHaveBeenCalled()
  })

  it('loads the three feeds on first open (once across a close/reopen) and runs the empty scenario for the baseline', async () => {
    mount()
    await openPanel()
    expect(screen.getByText('Saved 2024 return')).toBeTruthy()
    expect(screen.queryByText('Δ by jurisdiction')).toBeNull()
    expect(screen.getByText('Full comparison').closest('details')?.open).toBe(false)
    expect(vi.mocked(fetchHoldings)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetchLots)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetchLimits)).toHaveBeenCalledWith(2024)
    await waitFor(() => expect(vi.mocked(runWhatIf)).toHaveBeenCalledWith({ year: 2024, sales: [], espp_sales: [] }))
    fireEvent.click(openButton())
    fireEvent.click(openButton())
    await waitFor(() => expect(addSale()).toBeTruthy())
    expect(vi.mocked(fetchHoldings)).toHaveBeenCalledTimes(1)
  })

  it('keeps a cold result behind loading until the feeds arrive, then preserves the form during later previews', async () => {
    const holdings = deferred<HoldingsResponse>()
    vi.mocked(fetchHoldings).mockReturnValueOnce(holdings.promise)
    const { container } = mount('/taxes?whatif=annual_salary%3A210000', {
      defaultOpen: true,
      definitions: [{ key: 'annual_salary', label: 'Annual Salary' }],
    })
    await act(async () => {}) // the preview can answer before the holdings feed
    expect(screen.getByRole('heading', { name: /What-if — 2024/ })).toBeTruthy()
    expect(screen.getByText('Loading holdings, ESPP lots and limits…')).toBeTruthy()
    expect(container.querySelector('.whatif-result')).toBeNull()
    expect(screen.queryByLabelText('Pin label')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add sale' })).toBeNull()

    await act(async () => { holdings.resolve(holdingsFixture()) })
    await formReady()
    const controls = container.querySelector('.whatif-controls')
    const override = field('Override 1 value')
    expect(controls).not.toBeNull()
    expect(container.querySelector('.whatif-result')).not.toBeNull()
    expect(override.value).toBe('$210,000.00')

    const later = deferred<WhatIfOut>()
    vi.mocked(runWhatIf).mockReturnValueOnce(later.promise)
    fireEvent.click(addSale())
    await waitFor(() => expect(lastBody()?.sales).toHaveLength(1))
    expect(container.querySelector('.whatif-controls')).toBe(controls)
    expect(field('Override 1 value')).toBe(override)
    expect(field('Sale 1 shares').value).toBe('100.0000')
    await act(async () => { later.resolve(resultFixture()) })
  })

  it('keeps a cold legacy link loading until its normalized sale preview settles', async () => {
    const holdings = deferred<HoldingsResponse>()
    const sale = deferred<WhatIfOut>()
    vi.mocked(fetchHoldings).mockReturnValueOnce(holdings.promise)
    vi.mocked(runWhatIf).mockImplementation((body) => body.sales.length > 0
      ? sale.promise
      : Promise.resolve(resultFixture({ sale_details: [] })))
    const { container } = mount('/taxes?whatif=VTI', { defaultOpen: true })
    await act(async () => {})
    expect(container.querySelector('.whatif-result')).toBeNull()
    await act(async () => { holdings.resolve(holdingsFixture()) })
    await waitFor(() => expect(lastBody()?.sales[0]?.security_id).toBe(7))
    expect(url()).toBe('/taxes?whatif=sale%3A7%3A100.0000%3A62.50')
    expect(screen.getByText('Running the scenario…')).toBeTruthy()
    expect(screen.queryByText(/Choose a change to preview/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add sale' })).toBeNull()

    await act(async () => { sale.resolve(resultFixture()) })
    await formReady()
    expect(field('Sale 1 shares').value).toBe('100.0000')
    expect(container.querySelector('.whatif-result')).not.toBeNull()
  })

  it('can reset a legacy sale while its first preview is pending without stranding the loading view', async () => {
    const sale = deferred<WhatIfOut>()
    vi.mocked(runWhatIf).mockImplementation((body) => body.sales.length > 0
      ? sale.promise
      : Promise.resolve(resultFixture({ sale_details: [] })))
    mount('/taxes?whatif=VTI', { defaultOpen: true })
    await waitFor(() => expect(lastBody()?.sales[0]?.security_id).toBe(7))
    expect(screen.queryByRole('button', { name: 'Add sale' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Reset to actual' }))
    await formReady()
    expect(url()).toBe('/taxes')
    expect(screen.getByText(/Choose a change to preview/)).toBeTruthy()
    await act(async () => { sale.resolve(resultFixture()) })
    expect(screen.queryByLabelText('Sale 1 shares')).toBeNull()
    expect(url()).toBe('/taxes')
  })

  it('Add sale prefills the first held security at its quote, writes the URL and runs at once; the second row moves on', async () => {
    mount()
    await openPanel()
    fireEvent.click(addSale())
    expect(url()).toBe('/taxes?whatif=sale%3A7%3A100.0000%3A62.50')
    await waitFor(() =>
      expect(lastBody()).toEqual({ year: 2024, sales: [{ security_id: 7, shares: '100.0000', price: '62.50', term: 'long' }], espp_sales: [] }),
    )
    expect((screen.getByLabelText('Sell') as HTMLSelectElement).value).toBe('7')
    expect(document.activeElement).toBe(screen.getByLabelText('Sell'))
    expect(field('Sale 1 price').closest('label')?.textContent).toContain('Price')
    expect(field('Sale 1 shares').closest('label')?.textContent).toContain('Shares')
    expect(field('Sale 1 shares').value).toBe('100.0000')
    fireEvent.click(addSale())
    // QQQ is unpriced: no price field, the omit case.
    expect(url()).toBe('/taxes?whatif=sale%3A7%3A100.0000%3A62.50&whatif=sale%3A9%3A10.0000')
    expect(addSale().disabled).toBe(true)
  })

  it('typing shares debounces (400 ms) and a blank price is OMITTED; blur commits immediately', async () => {
    vi.useFakeTimers()
    try {
      mount('/taxes?whatif=sale%3A7%3A100.0000%3A62.50')
      await act(async () => {})
      fireEvent.change(field('Sale 1 shares'), { target: { value: '40' } })
      expect(url()).toBe('/taxes?whatif=sale%3A7%3A100.0000%3A62.50')
      await act(async () => {
        vi.advanceTimersByTime(400)
      })
      expect(url()).toBe('/taxes?whatif=sale%3A7%3A40%3A62.50')
      fireEvent.change(field('Sale 1 price'), { target: { value: '' } })
      fireEvent.blur(field('Sale 1 price'))
      expect(url()).toBe('/taxes?whatif=sale%3A7%3A40')
      await act(async () => {})
      const body = lastBody()!
      expect(body.sales).toEqual([{ security_id: 7, shares: '40', term: 'long' }])
      expect('price' in body.sales[0]).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a term click is immediate and spells S in the URL', async () => {
    mount('/taxes?whatif=sale%3A7%3A40')
    await waitFor(() => expect(screen.getByRole('group', { name: 'Sale 1 term' })).toBeTruthy())
    fireEvent.click(within(screen.getByRole('group', { name: 'Sale 1 term' })).getByRole('button', { name: 'Short' }))
    expect(url()).toBe('/taxes?whatif=sale%3A7%3A40%3A%3AS')
    await waitFor(() => expect(lastBody()?.sales[0].term).toBe('short'))
  })

  it('refuses an oversell / zero / bad price in the box’s words, spending no request and leaving the URL alone', async () => {
    mount('/taxes?whatif=sale%3A7%3A40')
    await waitFor(() => expect(vi.mocked(runWhatIf)).toHaveBeenCalledTimes(1))
    await formReady()
    fireEvent.change(field('Sale 1 shares'), { target: { value: '200' } })
    fireEvent.blur(field('Sale 1 shares'))
    expect(screen.getByRole('alert').textContent).toContain('selling 200 VTI — only 100.0000 held')
    expect(url()).toBe('/taxes?whatif=sale%3A7%3A40')
    fireEvent.change(field('Sale 1 shares'), { target: { value: '0' } })
    fireEvent.blur(field('Sale 1 shares'))
    expect(screen.getByRole('alert').textContent).toContain('VTI: shares must be a number greater than 0')
    fireEvent.change(field('Sale 1 price'), { target: { value: '-5' } })
    fireEvent.blur(field('Sale 1 price'))
    expect(screen.getByRole('alert').textContent).toContain('VTI: price must be a number greater than 0, or blank')
    expect(vi.mocked(runWhatIf)).toHaveBeenCalledTimes(1)
  })

  it('prefills an ESPP leg from the first unsold lot at the lots quote and runs', async () => {
    mount()
    await openPanel()
    fireEvent.click(addEsppSale())
    expect(url()).toBe('/taxes?whatif=espp%3A3%3A150.00000')
    const select = screen.getByLabelText('ESPP lot') as HTMLSelectElement
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Feb 28, 2026 — 30 sh'])
    await waitFor(() => expect(lastBody()).toEqual({ year: 2024, sales: [], espp_sales: [{ lot_id: 3, sale_price: '150.00000' }] }))
  })

  it('renders the two Δ tiles, the ten compare rows (NIIT from niit_tax) and the changed inputs as they arrived', async () => {
    vi.mocked(runWhatIf).mockResolvedValue(
      resultFixture({
        baseline: { ...summaryFixture(2024, '376543.22', '0.246914'), niit: { taxable_income: '0.00', gains_amount: '1989.28', tax: '75.59', effective_rate: null } },
        scenario: { ...summaryFixture(2024, '372222.22', '0.281234'), niit: { taxable_income: '0.00', gains_amount: '1989.28', tax: '0.00', effective_rate: null } },
        delta: { ...resultFixture().delta, niit_tax: '-75.59' },
      }),
    )
    mount('/taxes?whatif=sale%3A7%3A100.0000%3A62.50')
    await screen.findByText('Total tax change')
    expect(tile('Total tax change').querySelector('.stat-value')?.textContent).toBe('+$4,321.00')
    expect(tile('Total tax change').querySelector('.stat-delta')?.className).toContain('stat-delta-negative')
    expect(tile('Effective rate').querySelector('.stat-value')?.textContent).toBe('24.7% → 28.1%')
    // The rate's second line (2026-09-25 polish spec §4.4): the points it moved, no glyph — a level,
    // not a movement.
    expect(tile('Effective rate').querySelector('.stat-delta')?.textContent).toBe('3.4 pts higher')
    expect(tile('Effective rate').querySelector('.stat-delta')?.className).toContain('stat-delta-neutral')
    const niit = screen.getByText('NIIT').closest('tr') as HTMLElement
    expect(within(niit).getAllByRole('cell').map((c) => c.textContent)).toEqual(['NIIT', '$75.59', '$0.00', '-$75.59'])
    expect(within(niit).getByText('-$75.59').className).toContain('delta-chip-positive') // less NIIT reads green
    const takeHome = screen.getByText('Take-home').closest('tr') as HTMLElement
    expect(within(takeHome).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Take-home', '$376,543.22', '$372,222.22', '-$4,321.00'])
    expect(screen.getByText('LTCG: Brokerage Gain/Loss — $12,000.00 → $30,500.00')).toBeTruthy()
    expect(screen.getByText('$1,250.00')).toBeTruthy()
    // WHERE it moved, beside how much: the per-jurisdiction Δ bar, through the one chart
    // mount the chart spec allows.
    expect(
      screen.getByLabelText('Change in tax by jurisdiction, scenario minus baseline'),
    ).toBeTruthy()
    expect(screen.getByText('Δ by jurisdiction').closest('.chart-card-header')?.querySelector('.chart-card-utility')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Sale legs' }).tabIndex).toBe(0)
  })

  // The kpi row's labels in order — the tile() helper finds one tile, this reads the row.
  const kpiLabels = () =>
    Array.from(document.querySelectorAll('.sandbox-preview .stat-label-text')).map(
      (node) => node.textContent?.trim(),
    )

  // The Feb 29 2024 lot's shape (2026-09-23 spec §W7): a $59.5K qualified sale read "Δ take-home
  // −$11,651" — an income concept that never counts the proceeds.
  const SALE_SUMMARY = {
    proceeds: '59500.00',
    gain: '38250.00',
    tax_due: '11651.00',
    net_cash: '47849.00',
    after_tax_gain: '26599.00',
  }

  it('a sale reads in cash: Proceeds · Tax due · Net cash · After-tax gain, with no Δ take-home (2026-09-23 spec §W7)', async () => {
    vi.mocked(runWhatIf).mockResolvedValue(resultFixture({ sale_summary: SALE_SUMMARY }))
    mount('/taxes?whatif=sale%3A7%3A100.0000%3A62.50')
    await screen.findByText('Net sale cash')
    expect(kpiLabels()).toEqual(['Total tax change', 'Net sale cash', 'Proceeds', 'Tax due on sales', 'After-tax gain'])
    expect(tile('Proceeds').querySelector('.stat-value')?.textContent).toBe('$59,500.00')
    expect(tile('Tax due on sales').querySelector('.stat-value')?.textContent).toBe('$11,651.00')
    // Net cash = proceeds − tax due; the after-tax gain = gain − tax due, positive and green.
    expect(tile('Net sale cash').querySelector('.stat-value')?.textContent).toBe('$47,849.00')
    const gain = tile('After-tax gain')
    expect(gain.querySelector('.stat-value')?.textContent).toBe('$26,599.00')
    expect(gain.querySelector('.stat-delta')?.textContent).toContain('$38,250 gain before tax')
    expect(gain.querySelector('.stat-delta')?.className).toContain('stat-delta-positive')
    // 2026-09-25 polish spec §4.4: the mixed row's three bare tiles get lines from the payload.
    const line = (label: string) => tile(label).querySelector('.stat-delta')?.textContent
    expect(line('Proceeds')).toBe('1 sale')
    expect(line('Tax due on sales')).toBe('30.5% of the gain')
    expect(line('Net sale cash')).toBe('80.4% of proceeds')
    expect(screen.queryByText('Take-home change')).toBeNull()
    // No overrides: tax due IS the whole Δ, so there is nothing to reconcile below.
    expect(screen.queryByText(/Tax due and net cash cover sales only/)).toBeNull()
    // The totals and the rates stay in the compare table.
    expect(screen.getByText('Take-home').closest('tr')).toBeTruthy()
  })

  it('a sale at a loss reads as tax saved and an after-tax loss, never a negative tax due (code-quality M6)', async () => {
    const LOSS = {
      proceeds: '8000.00',
      gain: '-4000.00',
      tax_due: '-1200.00',
      net_cash: '9200.00',
      after_tax_gain: '-2800.00',
    }
    vi.mocked(runWhatIf).mockResolvedValue(resultFixture({ sale_summary: LOSS }))
    mount('/taxes?whatif=sale%3A7%3A40&whatif=annual_salary%3A210000', { definitions: DEFS, inputs: INPUTS })
    await screen.findByText('Net sale cash')
    expect(kpiLabels()).toEqual(['Total tax change', 'Net sale cash', 'Proceeds', 'Tax saved on sales', 'After-tax loss'])
    expect(tile('Tax saved on sales').querySelector('.stat-value')?.textContent).toBe('$1,200.00')
    expect(tile('Net sale cash').querySelector('.stat-value')?.textContent).toBe('$9,200.00')
    const loss = tile('After-tax loss')
    expect(loss.querySelector('.stat-value')?.textContent).toBe('$2,800.00')
    expect(loss.querySelector('.stat-delta')?.textContent).toContain('$4,000 loss before tax')
    expect(loss.querySelector('.stat-delta')?.className).toContain('stat-delta-negative')
    // The overrides note names the tile it is about.
    expect(
      screen.getByText('Tax saved and net cash cover sales only. The total tax change includes overrides.'),
    ).toBeTruthy()
  })

  it('with overrides beside the sales, says tax due counts the sales only', async () => {
    vi.mocked(runWhatIf).mockResolvedValue(resultFixture({ sale_summary: SALE_SUMMARY }))
    mount('/taxes?whatif=sale%3A7%3A40&whatif=annual_salary%3A210000', { definitions: DEFS, inputs: INPUTS })
    await screen.findByText('Net sale cash')
    expect(
      screen.getByText('Tax due and net cash cover sales only. The total tax change includes overrides.'),
    ).toBeTruthy()
  })

  // The rate's line agrees with the "a% → b%" beside it (2026-09-25 polish review): it is the move
  // between the two DISPLAYED rates, so 24.74% → 24.86% (shown 24.7% → 24.9%) reads 0.2 points, and
  // two rates that display alike read "no change".
  it('words the effective rate’s move from the rates it displays', async () => {
    vi.mocked(runWhatIf).mockResolvedValue(
      resultFixture({ baseline: summaryFixture(2024, '376543.22', '0.2474'), scenario: summaryFixture(2024, '372222.22', '0.2486') }),
    )
    mount('/taxes?whatif=sale%3A7%3A100.0000%3A62.50')
    await screen.findByText('Total tax change')
    expect(tile('Effective rate').querySelector('.stat-value')?.textContent).toBe('24.7% → 24.9%')
    expect(tile('Effective rate').querySelector('.stat-delta')?.textContent).toBe('0.2 pts higher')
    cleanup()
    vi.mocked(runWhatIf).mockResolvedValue(
      resultFixture({ baseline: summaryFixture(2024, '376543.22', '0.2474'), scenario: summaryFixture(2024, '372222.22', '0.2466') }),
    )
    mount('/taxes?whatif=sale%3A7%3A100.0000%3A62.50')
    await screen.findByText('Total tax change')
    expect(tile('Effective rate').querySelector('.stat-value')?.textContent).toBe('24.7% → 24.7%')
    expect(tile('Effective rate').querySelector('.stat-delta')?.textContent).toBe('no change')
    cleanup()
    // A rate the engine could not give ("—") has no move to word — not "no change".
    vi.mocked(runWhatIf).mockResolvedValue(
      resultFixture({ baseline: summaryFixture(2024, '376543.22', null), scenario: summaryFixture(2024, '372222.22', '0.2466') }),
    )
    mount('/taxes?whatif=sale%3A7%3A100.0000%3A62.50')
    await screen.findByText('Total tax change')
    expect(tile('Effective rate').querySelector('.stat-value')?.textContent).toBe('— → 24.7%')
    expect(tile('Effective rate').querySelector('.stat-delta')?.textContent ?? '').toBe('')
  })

  it('keeps the three Δ tiles for a scenario with nothing sold', async () => {
    vi.mocked(runWhatIf).mockResolvedValue(resultFixture({ sale_details: [], sale_summary: null }))
    mount('/taxes?whatif=annual_salary%3A210000', { definitions: DEFS, inputs: INPUTS })
    await screen.findByText('Total tax change')
    expect(kpiLabels()).toEqual(['Total tax change', 'Take-home change', 'Effective rate'])
    expect(screen.queryByText('Net sale cash')).toBeNull()
  })

  it('no longer disclaims FICA on ESPP income: the engine leaves it out of the payroll bases (2026-09-23 spec §W6)', async () => {
    mount('/taxes')
    await openPanel()
    const disclaimer = screen.getByText(/^Sales are classified at average cost/)
    expect(disclaimer.textContent).toBe(
      `Sales are classified at average cost, the app's only basis method, and ESPP ordinary income ` +
        'lands in Other W2 Income. Long/short is your call: imported transactions carry no dates, so ' +
        'the app cannot verify a holding period. Nothing here is stored.',
    )
    expect(disclaimer.textContent).not.toMatch(/FICA|Medicare|Social Security|SDI/)
  })

  it('the moved list speaks each input’s unit: a percent as a percent, a count whole (2026-09-23 spec §W10)', async () => {
    // The wire carries the unit and the key's own precision; "$0.98 → $0.95" and "$24.00 →
    // $20.00" were the old reading of a 97.53% share and a count of paychecks.
    vi.mocked(runWhatIf).mockResolvedValue(
      resultFixture({
        changed_inputs: [
          {
            key: 'unq_div_state_exempt_pct',
            label: 'Treasury-fund dividends — state-exempt share (%)',
            before: '0.9753',
            after: '0.9500',
            unit: 'percent',
          },
          { key: 'pay_periods', label: 'Pay periods', before: '24', after: '20', unit: 'count' },
          {
            key: 'ltcg_brokerage',
            label: 'LTCG: Brokerage Gain/Loss',
            before: '12000.00',
            after: '30500.00',
            unit: 'money',
          },
        ],
      }),
    )
    mount('/taxes?whatif=sale%3A7%3A100.0000%3A62.50')
    expect(
      await screen.findByText('Treasury-fund dividends — state-exempt share (%) — 97.53% → 95%'),
    ).toBeTruthy()
    expect(screen.getByText('Pay periods — 24 → 20')).toBeTruthy()
    expect(screen.getByText('LTCG: Brokerage Gain/Loss — $12,000.00 → $30,500.00')).toBeTruthy()
  })

  it('says nothing moved rather than drawing seven bars of zero', async () => {
    vi.mocked(runWhatIf).mockResolvedValue(
      resultFixture({
        delta: {
          total_tax: '0.00',
          take_home: '0.00',
          federal_tax: '0.00',
          state_tax: '0.00',
          medicare_tax: '0.00',
          social_security_tax: '0.00',
          disability_tax: '0.00',
          capital_gains_tax: '0.00',
          effective_rate: null,
        },
      }),
    )
    mount('/taxes?whatif=sale%3A7%3A40')
    expect(
      await screen.findByText('Nothing moved — every jurisdiction computes to the stored year.'),
    ).toBeTruthy()
    expect(screen.queryByTestId('echart')).toBeNull()
  })

  it('an absent NIIT block prints the em dash', async () => {
    mount('/taxes?whatif=sale%3A7%3A100.0000%3A62.50')
    const niit = (await screen.findByText('NIIT')).closest('tr') as HTMLElement
    expect(within(niit).getAllByRole('cell').map((c) => c.textContent)).toEqual(['NIIT', '—', '—', '—'])
  })

  it('keeps the last result under the stale line when a run fails, in the server’s words', async () => {
    mount('/taxes?whatif=sale%3A7%3A100.0000%3A62.50')
    await screen.findByText('Total tax change')
    await formReady()
    vi.mocked(runWhatIf).mockRejectedValueOnce(new ApiError('unknown input key: nope', 422))
    fireEvent.click(within(screen.getByRole('group', { name: 'Sale 1 term' })).getByRole('button', { name: 'Short' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('unknown input key: nope — this scenario may be showing earlier data.')
    expect(screen.getByText('Total tax change')).toBeTruthy()
  })

  it('renders scenario warnings in the advisory register, never as an error', async () => {
    vi.mocked(runWhatIf).mockResolvedValue(resultFixture({ warnings: ['VTI: acquisition dates unknown — treated as long-term'] }))
    mount('/taxes?whatif=sale%3A7%3A100.0000%3A62.50')
    const warning = await screen.findByText('VTI: acquisition dates unknown — treated as long-term')
    expect(warning.closest('.tax-warnings')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('lets only the NEWEST of two overlapping runs land', async () => {
    const slow = deferred<WhatIfOut>()
    const fast = deferred<WhatIfOut>()
    mount()
    await openPanel()
    await waitFor(() => expect(vi.mocked(runWhatIf)).toHaveBeenCalledTimes(1))
    vi.mocked(runWhatIf).mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise)
    fireEvent.click(addSale())
    fireEvent.click(addEsppSale())
    await act(async () => {
      fast.resolve(resultFixture({ delta: { ...resultFixture().delta, total_tax: '2222.22' } }))
    })
    expect(tile('Total tax change').querySelector('.stat-value')?.textContent).toBe('+$2,222.22')
    await act(async () => {
      slow.resolve(resultFixture({ delta: { ...resultFixture().delta, total_tax: '1111.11' } }))
    })
    expect(tile('Total tax change').querySelector('.stat-value')?.textContent).toBe('+$2,222.22')
  })

  it('surfaces a feed failure without pretending the book is empty, and retries it', async () => {
    vi.mocked(fetchHoldings).mockRejectedValueOnce(new ApiError('Network error', 0))
    mount()
    fireEvent.click(openButton())
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Network error')
    expect(screen.queryByRole('button', { name: 'Add sale' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(addSale()).toBeTruthy())
    expect(vi.mocked(fetchHoldings)).toHaveBeenCalledTimes(2)
  })

  it('re-runs the URL’s scenario against the new year when the page remounts it', async () => {
    const { rerender } = mount('/taxes?whatif=sale%3A7%3A40')
    await waitFor(() => expect(lastBody()?.year).toBe(2024))
    rerender(
      <MemoryRouter initialEntries={['/taxes?whatif=sale%3A7%3A40']}>
        <WhatIfPanel key="whatif-2025" year={2025} />
        <Url />
      </MemoryRouter>,
    )
    await waitFor(() => expect(lastBody()).toEqual({ year: 2025, sales: [{ security_id: 7, shares: '40', term: 'long' }], espp_sales: [] }))
    expect(screen.getByRole('heading', { name: /What-if — 2025/ })).toBeTruthy()
  })

  it('opens and runs when a link lands entries while the card is already mounted', async () => {
    // The assistant's "Open in what-if" fired from /taxes: same page, same YEAR, so nothing
    // remounts — the entries have to be read every render, not just in the initializer, or
    // the link would move the address bar and nothing else.
    render(
      <MemoryRouter initialEntries={['/taxes']}>
        <WhatIfPanel year={2024} />
        <Url />
        <Link to="/taxes?whatif=sale%3A7%3A40">open it</Link>
      </MemoryRouter>,
    )
    expect(openButton().getAttribute('aria-expanded')).toBe('false')
    expect(vi.mocked(runWhatIf)).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('link', { name: 'open it' }))
    await waitFor(() => expect(addSale()).toBeTruthy())
    expect(openButton().getAttribute('aria-expanded')).toBe('true')
    await waitFor(() =>
      expect(lastBody()?.sales).toEqual([{ security_id: 7, shares: '40', term: 'long' }]),
    )
    // The feeds are still fetched ONCE — the effect follows `open`, the ref inside is the guard.
    expect(vi.mocked(fetchHoldings)).toHaveBeenCalledTimes(1)

    // ...and the latch: a card closed BY HAND stays closed while the URL still holds its
    // entries, so the re-open follows a navigation and never a re-render.
    fireEvent.click(openButton())
    expect(openButton().getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: 'Open what-if' }))
    fireEvent.click(openButton())
    expect(openButton().getAttribute('aria-expanded')).toBe('false')
  })

  it('re-opens a hand-closed card for a DIFFERENT link', async () => {
    // The latch remembers WHICH entries were arrived at, not merely that there were some:
    // "arriving opens and runs" (spec §6) is about the scenario, and a second answer from
    // the assistant is a second arrival. Keyed on a boolean, every link after the first
    // would move the address bar and leave the card shut on somebody else's numbers.
    render(
      <MemoryRouter initialEntries={['/taxes']}>
        <WhatIfPanel year={2024} />
        <Url />
        <Link to="/taxes?whatif=sale%3A7%3A40">open it</Link>
        <Link to="/taxes?whatif=sale%3A9%3A10">open another</Link>
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('link', { name: 'open it' }))
    await waitFor(() => expect(openButton().getAttribute('aria-expanded')).toBe('true'))
    fireEvent.click(openButton())
    expect(openButton().getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(screen.getByRole('link', { name: 'open another' }))
    expect(openButton().getAttribute('aria-expanded')).toBe('true')
    await waitFor(() =>
      expect(lastBody()?.sales).toEqual([{ security_id: 9, shares: '10', term: 'long' }]),
    )
  })

  // --- legacy aliases (spec §6) -----------------------------------------------------------

  it('normalizes ?whatif=TICKER into a sale entry once the holdings land, in one replace', async () => {
    mount('/taxes?whatif=qqq&year=2024')
    expect(openButton().getAttribute('aria-expanded')).toBe('true')
    await waitFor(() => expect(url()).toBe('/taxes?year=2024&whatif=sale%3A9%3A10.0000'))
    await waitFor(() => expect(lastBody()?.sales).toEqual([{ security_id: 9, shares: '10.0000', term: 'long' }]))
    expect(vi.mocked(fetchHoldings)).toHaveBeenCalledTimes(1)
  })

  it('normalizes ?whatif-lot=<id> into an espp entry at the lots quote, and drops a sold lot silently', async () => {
    mount('/taxes?whatif-lot=3')
    await waitFor(() => expect(url()).toBe('/taxes?whatif=espp%3A3%3A150.00000'))
    cleanup()
    vi.mocked(fetchHoldings).mockResolvedValue(holdingsFixture())
    vi.mocked(fetchLots).mockResolvedValue(lotsFixture())
    mount('/taxes?whatif-lot=4')
    await waitFor(() => expect(addEsppSale()).toBeTruthy())
    // The alias rewrite rides the feeds' promise, and the hook coalesces the write into the
    // next commit, so the drop lands a tick after the form does.
    await waitFor(() => expect(url()).toBe('/taxes'))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  // --- input overrides (D1, design 2026-08-31; rows reworked 2026-09-23 spec §B7) -----------

  const DEFS = [
    { key: 'annual_salary', label: 'Annual Salary' },
    { key: 'itemized_deduction', label: 'Itemized Deduction' },
  ]
  // The stored year the prefill reads: a two-column salary, summed as the household figure an
  // override replaces.
  const INPUTS: TaxInputsOut = {
    year: 2024,
    filing_status: 'married_joint',
    people: [{ id: 1, name: 'Me' }, { id: 2, name: 'Partner' }],
    sections: [
      {
        section: 'income',
        items: [
          { key: 'annual_salary', label: 'Annual Salary', sort_order: 1, is_derived: false, unit: 'money', suggestion_source: null, formula: null, is_per_person: true, person_id: 1, value: '150000.00', suggested: null },
          { key: 'annual_salary', label: 'Annual Salary', sort_order: 1, is_derived: false, unit: 'money', suggestion_source: null, formula: null, is_per_person: true, person_id: 2, value: '62930.00', suggested: null },
          { key: 'itemized_deduction', label: 'Itemized Deduction', sort_order: 2, is_derived: false, unit: 'money', suggestion_source: null, formula: null, is_per_person: false, person_id: null, value: null, suggested: null },
        ],
      },
    ],
  }
  const addOverride = () => screen.getByRole('button', { name: 'Add override' }) as HTMLButtonElement
  const keyPicker = (index = 0) => screen.getAllByLabelText('Override')[index] as HTMLSelectElement
  const clearBox = (index = 0) =>
    screen.getAllByRole('checkbox', { name: /Clear this input/ })[index] as HTMLInputElement
  // A debounce and then some: long enough for a request the panel should NOT have made.
  const settleRuns = () => act(async () => new Promise((resolve) => setTimeout(resolve, 500)))
  const typeOverride = (label: string, text: string) => {
    fireEvent.focus(field(label))
    fireEvent.change(field(label), { target: { value: text } })
    fireEvent.blur(field(label))
  }

  // Audit W2: one click on "Add override" wrote `annual_salary:null`, modelled salary = $0
  // (Δ tax −$62,403) and offered "Apply 1 override" — a stored salary one confirm from deletion.
  it('Add override starts an empty row: no key, nothing in the URL, no request', async () => {
    mount('/taxes', { definitions: DEFS, inputs: INPUTS })
    await openPanel()
    await waitFor(() => expect(vi.mocked(runWhatIf)).toHaveBeenCalledTimes(1)) // the baseline
    fireEvent.click(addOverride())
    expect(url()).toBe('/taxes')
    expect(keyPicker().value).toBe('')
    expect(within(keyPicker()).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Choose an input…',
      'Annual Salary (annual_salary)',
      'Itemized Deduction (itemized_deduction)',
    ])
    // The picker is where the next keystroke belongs.
    expect(document.activeElement).toBe(keyPicker())
    expect(field('Override 1 value').disabled).toBe(true)
    expect(clearBox().disabled).toBe(true)
    await settleRuns()
    expect(vi.mocked(runWhatIf)).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: /^Apply \d+ override/ })).toBeNull()
  })

  it('choosing a key pre-fills the stored value and still models nothing', async () => {
    mount('/taxes', { definitions: DEFS, inputs: INPUTS })
    await openPanel()
    fireEvent.click(addOverride())
    fireEvent.change(keyPicker(), { target: { value: 'annual_salary' } })
    expect(keyPicker().value).toBe('annual_salary')
    expect(field('Override 1 value').value).toBe('$212,930.00') // both columns, summed
    expect(url()).toBe('/taxes')
    expect(screen.getByText(/Not in the scenario yet/)).toBeTruthy()
    await settleRuns()
    expect(vi.mocked(runWhatIf)).toHaveBeenCalledTimes(1)
  })

  it('a value that differs from the stored one joins the scenario; the stored value or a blank takes it back out', async () => {
    mount('/taxes', { definitions: DEFS, inputs: INPUTS })
    await openPanel()
    fireEvent.click(addOverride())
    fireEvent.change(keyPicker(), { target: { value: 'annual_salary' } })
    typeOverride('Override 1 value', '$250,000')
    expect(url()).toBe('/taxes?whatif=annual_salary%3A250000')
    await waitFor(() => expect(lastBody()?.overrides).toEqual({ annual_salary: '250000' }))
    expect(screen.queryByText(/Not in the scenario yet/)).toBeNull()

    // The stored figure again is "no change": out of the scenario, the row stays where it was.
    typeOverride('Override 1 value', '212930')
    expect(url()).toBe('/taxes')
    expect(keyPicker().value).toBe('annual_salary')
    // …and a blank box is never "clear": it too leaves the scenario, modelling nothing.
    typeOverride('Override 1 value', '250000')
    expect(url()).toBe('/taxes?whatif=annual_salary%3A250000')
    typeOverride('Override 1 value', '')
    expect(url()).toBe('/taxes')
    expect(screen.getByText(/Not in the scenario yet/)).toBeTruthy()
    // Code review M5: "no change" shows the stored figure, whether reached by a blank box or by
    // unticking Clear — never an empty box beside "change it from the stored $212,930.00".
    expect(field('Override 1 value').value).toBe('$212,930.00')
  })

  it('clearing an input is the explicit checkbox; unticking it returns the row to the stored value', async () => {
    mount('/taxes', { definitions: DEFS, inputs: INPUTS })
    await openPanel()
    fireEvent.click(addOverride())
    fireEvent.change(keyPicker(), { target: { value: 'annual_salary' } })
    fireEvent.click(clearBox())
    expect(url()).toBe('/taxes?whatif=annual_salary%3Anull')
    await waitFor(() => expect(lastBody()?.overrides).toEqual({ annual_salary: null }))
    expect(clearBox().checked).toBe(true)
    expect(field('Override 1 value').disabled).toBe(true)
    fireEvent.click(clearBox())
    expect(url()).toBe('/taxes')
    expect(field('Override 1 value').value).toBe('$212,930.00')
  })

  it('a legacy ?whatif=key:null link arrives as an explicit clear row, meaning unchanged', async () => {
    mount('/taxes?whatif=annual_salary%3Anull', { definitions: DEFS, inputs: INPUTS })
    await waitFor(() => expect(lastBody()?.overrides).toEqual({ annual_salary: null }))
    await formReady()
    expect(keyPicker().value).toBe('annual_salary')
    expect(clearBox().checked).toBe(true)
    expect(url()).toBe('/taxes?whatif=annual_salary%3Anull')
  })

  it('Apply waits until every override row is complete, and says why', async () => {
    const apply = () =>
      screen.getByRole('button', { name: 'Apply 1 override to 2024' }) as HTMLButtonElement
    mount('/taxes?whatif=annual_salary%3A250000', { definitions: DEFS, inputs: INPUTS })
    await screen.findByText('Total tax change')
    await formReady()
    expect((apply().getAttribute('aria-disabled') === 'true')).toBe(false)
    fireEvent.click(addOverride())
    expect((apply().getAttribute('aria-disabled') === 'true')).toBe(true)
    expect(screen.getByText(/Finish or remove the override row that is not in the scenario yet/)).toBeTruthy()
    // Code review M4: the visible reason is the disabled button's description, not only a title.
    const describedBy = apply().getAttribute('aria-describedby') ?? ''
    expect(document.getElementById(describedBy)?.textContent).toMatch(
      /^Finish or remove the override row that is not in the scenario yet/,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Remove override 2' }))
    expect((apply().getAttribute('aria-disabled') === 'true')).toBe(false)
  })

  // Review of 2026-09-23 §B7: re-keying a row already in the scenario used to carry its figure
  // (or its Clear) to the new input — `annual_salary:250000` became `itemized_deduction:250000`
  // at once, Apply enabled. Every key choice is a fresh one.
  it('choosing another key is a fresh choice: the old override leaves, the new input starts at its stored value', async () => {
    mount('/taxes?whatif=itemized_deduction%3A30000', { definitions: DEFS, inputs: INPUTS })
    await screen.findByText('Total tax change')
    await formReady()
    fireEvent.change(keyPicker(), { target: { value: 'annual_salary' } })
    expect(url()).toBe('/taxes')
    expect(keyPicker().value).toBe('annual_salary')
    expect(field('Override 1 value').value).toBe('$212,930.00')
    expect(screen.getByText(/Not in the scenario yet — change it from the stored \$212,930\.00/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Apply \d+ override/ })).toBeNull()
  })

  it('a ticked Clear does not travel to the next key either', async () => {
    mount('/taxes?whatif=itemized_deduction%3Anull', { definitions: DEFS, inputs: INPUTS })
    await waitFor(() => expect(lastBody()?.overrides).toEqual({ itemized_deduction: null }))
    await formReady()
    expect(clearBox().checked).toBe(true)
    fireEvent.change(keyPicker(), { target: { value: 'annual_salary' } })
    expect(url()).toBe('/taxes')
    expect(clearBox().checked).toBe(false)
    expect(field('Override 1 value').value).toBe('$212,930.00')
  })

  // House rule — percents are percents: a percent input showed its stored fraction as "$0.98"
  // and a count of pay periods as "$26.00".
  it('reads and writes each input in its own unit: a percent as a percent, a count as a whole number', async () => {
    const unitDefs = [
      { key: 'pay_periods', label: 'Pay Periods' },
      { key: 'unq_div_state_exempt_pct', label: 'State-exempt Dividend Share' },
    ]
    const item = (key: string, unit: 'count' | 'percent', personId: number | null, value: string) => ({
      key, label: key, sort_order: 1, is_derived: false, unit, suggestion_source: null, formula: null,
      is_per_person: personId !== null, person_id: personId, value, suggested: null,
    })
    const unitInputs: TaxInputsOut = {
      ...INPUTS,
      sections: [
        {
          section: 'income',
          items: [
            item('pay_periods', 'count', 1, '26.0000'),
            item('pay_periods', 'count', 2, '26.0000'),
            item('unq_div_state_exempt_pct', 'percent', null, '0.9753'),
          ],
        },
      ],
    }
    mount('/taxes', { definitions: unitDefs, inputs: unitInputs })
    await openPanel()
    fireEvent.click(addOverride())
    fireEvent.change(keyPicker(), { target: { value: 'unq_div_state_exempt_pct' } })
    expect(field('Override 1 value').value).toBe('97.53%')
    expect(screen.getByText(/change it from the stored 97\.53% or tick/)).toBeTruthy()
    // Typed as a percent, sent as the fraction the engine multiplies by.
    typeOverride('Override 1 value', '95')
    expect(url()).toBe('/taxes?whatif=unq_div_state_exempt_pct%3A0.95')

    fireEvent.click(addOverride())
    fireEvent.change(keyPicker(1), { target: { value: 'pay_periods' } })
    expect(field('Override 2 value').value).toBe('52') // both people's 26, the engine's own sum
    expect(screen.getByText(/change it from the stored 52 or tick/)).toBeTruthy()
    typeOverride('Override 2 value', '24.5')
    expect(screen.getByRole('alert').textContent).toContain(
      'Pay Periods: enter a whole number like 26 — or tick “Clear this input”',
    )
    typeOverride('Override 2 value', '48')
    expect(url()).toBe('/taxes?whatif=pay_periods%3A48&whatif=unq_div_state_exempt_pct%3A0.95')
  })

  it('Reset to actual clears an unfinished row even while the scenario itself is empty', async () => {
    mount('/taxes', { definitions: DEFS, inputs: INPUTS })
    await openPanel()
    const reset = () => screen.getByRole('button', { name: 'Reset to actual' }) as HTMLButtonElement
    expect(reset().disabled).toBe(true)
    fireEvent.click(addOverride())
    expect(reset().disabled).toBe(false)
    fireEvent.click(reset())
    expect(screen.queryByLabelText('Override')).toBeNull()
    expect(reset().disabled).toBe(true)
    expect(url()).toBe('/taxes')
  })

  // Code review M3: every row's Clear box had the same accessible name.
  it('names each Clear box by its row, keeping the visible words in the name', async () => {
    mount('/taxes?whatif=annual_salary%3A250000&whatif=itemized_deduction%3A30000', { definitions: DEFS, inputs: INPUTS })
    await screen.findByText('Total tax change')
    await formReady()
    expect(screen.getByRole('checkbox', { name: 'Clear this input (override 1)' })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: 'Clear this input (override 2)' })).toBeTruthy()
  })

  it('a row without a key says so in a placeholder that fits its box', async () => {
    mount('/taxes', { definitions: DEFS, inputs: INPUTS })
    await openPanel()
    fireEvent.click(addOverride())
    expect(field('Override 1 value').placeholder).toBe('pick input')
  })

  it('a row follows the URL when a link changes its value — to a clear, and back to a figure', async () => {
    render(
      <MemoryRouter initialEntries={['/taxes?whatif=annual_salary%3A250000']}>
        <WhatIfPanel year={2024} definitions={DEFS} inputs={INPUTS} defaultOpen />
        <Url />
        <Link to="/taxes?whatif=annual_salary%3Anull">clear it</Link>
        <Link to="/taxes?whatif=annual_salary%3A260000">raise it</Link>
      </MemoryRouter>,
    )
    await waitFor(() => expect(field('Override 1 value').value).toBe('$250,000.00'))
    fireEvent.click(screen.getByRole('link', { name: 'clear it' }))
    await waitFor(() => expect(clearBox().checked).toBe(true))
    expect(field('Override 1 value').disabled).toBe(true)
    fireEvent.click(screen.getByRole('link', { name: 'raise it' }))
    await waitFor(() => expect(clearBox().checked).toBe(false))
    expect(field('Override 1 value').value).toBe('$260,000.00')
    // Still one row: the link moved its value, it did not add a second one.
    expect(screen.getAllByLabelText('Override')).toHaveLength(1)
  })

  it('Reset to actual clears every override row, the unfinished ones too', async () => {
    mount('/taxes?whatif=annual_salary%3A250000', { definitions: DEFS, inputs: INPUTS })
    await screen.findByText('Total tax change')
    await formReady()
    fireEvent.click(addOverride())
    fireEvent.click(screen.getByRole('button', { name: 'Reset to actual' }))
    expect(url()).toBe('/taxes')
    expect(screen.queryByLabelText('Override')).toBeNull()
  })

  it('refuses a duplicated key and a garbled value in the box’s words, spending no request', async () => {
    mount('/taxes?whatif=annual_salary%3A210000&whatif=itemized_deduction%3A30000', { definitions: DEFS })
    await waitFor(() => expect(vi.mocked(runWhatIf)).toHaveBeenCalledTimes(1))
    await formReady()
    // The other row's key is offered, but not as a second row for it.
    expect(
      within(keyPicker(1)).getByRole('option', { name: 'Annual Salary (annual_salary)' }),
    ).toHaveProperty('disabled', true)
    fireEvent.change(keyPicker(1), { target: { value: 'annual_salary' } })
    expect(screen.getByRole('alert').textContent).toContain('Annual Salary is overridden twice — one row per key')
    typeOverride('Override 1 value', '12..3')
    expect(screen.getByRole('alert').textContent).toContain(
      'Annual Salary: enter a number like 210000 — or tick “Clear this input”',
    )
    expect(vi.mocked(runWhatIf)).toHaveBeenCalledTimes(1)
  })

  it('keeps Add override shut while a row waits for its key, once every key has a row, and with no definitions', async () => {
    mount('/taxes', { definitions: DEFS })
    await openPanel()
    fireEvent.click(addOverride())
    expect(addOverride().disabled).toBe(true) // the empty row first
    fireEvent.change(keyPicker(), { target: { value: 'annual_salary' } })
    expect(addOverride().disabled).toBe(false)
    fireEvent.click(addOverride())
    fireEvent.change(keyPicker(1), { target: { value: 'itemized_deduction' } })
    expect(addOverride().disabled).toBe(true) // every key has a row
    fireEvent.click(screen.getByRole('button', { name: 'Remove override 2' }))
    expect(addOverride().disabled).toBe(false)
    cleanup()
    vi.mocked(fetchHoldings).mockResolvedValue(holdingsFixture())
    vi.mocked(fetchLots).mockResolvedValue(lotsFixture())
    mount()
    await openPanel()
    expect(addOverride().disabled).toBe(true)
  })

  // The codec's own fence, not a looser Number() test: ".5", "+5" and "5." all pass
  // Number() but parseSale/parseEspp/parseOverride refuse them on arrival — a box that
  // accepted one would write an entry the very next decode drops, and the leg would vanish
  // without a word (lane P's BoxKnob, same lesson).
  it('refuses the spellings the URL codec would drop, in every box', async () => {
    mount('/taxes?whatif=sale%3A7%3A40&whatif=espp%3A3%3A150.00000&whatif=annual_salary%3A210000', {
      definitions: DEFS,
    })
    await waitFor(() => expect(vi.mocked(runWhatIf)).toHaveBeenCalledTimes(1))
    await formReady()
    const before = url()

    for (const bad of ['.5', '+5', '5.']) {
      fireEvent.change(field('Sale 1 shares'), { target: { value: bad } })
      fireEvent.blur(field('Sale 1 shares'))
      expect(screen.getByRole('alert').textContent).toContain('VTI: shares must be a number')
      fireEvent.change(field('Sale 1 price'), { target: { value: bad } })
      fireEvent.blur(field('Sale 1 price'))
      expect(screen.getByRole('alert').textContent).toContain('VTI: price must be a number')
      fireEvent.change(field('ESPP sale 1 price'), { target: { value: bad } })
      fireEvent.blur(field('ESPP sale 1 price'))
      expect(screen.getByRole('alert')).toBeTruthy()
      fireEvent.focus(field('Override 1 value'))
      fireEvent.change(field('Override 1 value'), { target: { value: bad } })
      fireEvent.blur(field('Override 1 value'))
      expect(screen.getByRole('alert').textContent).toContain('Annual Salary: enter a number')
    }

    // Nothing reached the URL, so nothing can silently vanish out of it on the next decode.
    expect(url()).toBe(before)
    expect(vi.mocked(runWhatIf)).toHaveBeenCalledTimes(1)
  })

  // --- presets, pins, Apply ----------------------------------------------------------------

  it('filters sale shortcuts locally and retains the contribution and reset paths', async () => {
    mount('/taxes', { definitions: DEFS })
    await openPanel()
    const filter = await screen.findByRole('searchbox', { name: 'Find a holding' })
    fireEvent.change(filter, { target: { value: 'qqq' } })
    expect(screen.queryByRole('button', {name: 'Sell all VTI'})).toBeNull()
    expect(screen.getByRole('button', {name: 'Sell all QQQ'})).toBeTruthy()
    expect(url()).toBe('/taxes')
    fireEvent.change(filter, { target: { value: 'none-found' } })
    expect(screen.getByText(/No holdings match/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Max 401(k)' }))
    expect(url()).toContain('trad_401k_contributions')
  })

  it('presets write knobs immediately; missing data disables a chip with its sentence', async () => {
    mount('/taxes', { definitions: DEFS })
    await openPanel()
    await waitFor(() => expect(vi.mocked(fetchLimits)).toHaveBeenCalled())
    fireEvent.click(await screen.findByRole('button', { name: 'Max 401(k)' }))
    expect(url()).toBe('/taxes?whatif=trad_401k_contributions%3A23500.00')
    fireEvent.click(screen.getByRole('button', { name: 'Sell all VTI' }))
    expect(url()).toBe('/taxes?whatif=sale%3A7%3A100.0000&whatif=trad_401k_contributions%3A23500.00')
    const qqq = screen.getByRole('button', { name: 'Sell all QQQ' }) as HTMLButtonElement
    expect(qqq.disabled).toBe(true)
    expect(qqq.title).toBe('No quote for QQQ — enter a price in Portfolio')
    const family = screen.getByRole('button', { name: 'Max HSA — family' }) as HTMLButtonElement
    expect(family.disabled).toBe(true)
    expect(family.title).toBe("Enter 2024's HSA family limit in Settings › Limits")
    expect((screen.getByRole('button', { name: 'Realize gains to the 15% ceiling' }) as HTMLButtonElement).title).toBe(
      "Enter 2024's capital-gains brackets first",
    )
  })

  it('pins the live scenario and shows it as a compare column; Reset empties the URL', async () => {
    mount('/taxes?whatif=sale%3A7%3A100.0000%3A62.50')
    await screen.findByText('Total tax change')
    await formReady() // the label's ticker comes from the holdings feed
    fireEvent.click(screen.getByRole('button', { name: 'Pin this scenario' }))
    // Two doors offer it: the pin row's chip and the compare column's own header.
    expect(screen.getAllByRole('button', { name: 'Unpin Sell 100.0000 VTI' })).toHaveLength(2)
    await waitFor(() => expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toContain('Sell 100.0000 VTIUnpin'))
    expect(JSON.parse(localStorage.getItem('finance.sandbox.taxes') ?? '{}').pins[0].entries).toEqual(['sale:7:100.0000:62.50'])
    fireEvent.click(screen.getByRole('button', { name: 'Reset to actual' }))
    expect(url()).toBe('/taxes')
    await waitFor(() => expect(lastBody()).toEqual({ year: 2024, sales: [], espp_sales: [] }))
  })

  it('holds Apply shut until the result on screen is the URL’s own answer', async () => {
    const applyButton = () =>
      screen.getByRole('button', { name: 'Apply 1 override to 2024' }) as HTMLButtonElement
    const { onApplyOverrides } = mount('/taxes?whatif=annual_salary%3A210000', {
      definitions: DEFS,
    })
    await screen.findByText('Total tax change')
    await formReady()
    expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(false)

    // Apply confirms `changed_inputs` from the run ON SCREEN but PUTs the URL's overrides —
    // so inside the run that follows a keystroke those are two different scenarios, and an
    // ungated button would confirm 210000's before → after and write 220000.
    const slow = deferred<WhatIfOut>()
    vi.mocked(runWhatIf).mockReturnValueOnce(slow.promise)
    fireEvent.focus(field('Override 1 value'))
    fireEvent.change(field('Override 1 value'), { target: { value: '220000' } })
    fireEvent.blur(field('Override 1 value'))
    await waitFor(() => expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(true))
    fireEvent.click(applyButton())
    expect(onApplyOverrides).not.toHaveBeenCalled()

    await act(async () => {
      slow.resolve(resultFixture())
    })
    await waitFor(() => expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(false))

    // The other half: a refusal leaves an OLDER result under the stale line, which is not
    // this scenario's answer either.
    vi.mocked(runWhatIf).mockRejectedValueOnce(new ApiError('unknown input key: nope', 422))
    fireEvent.focus(field('Override 1 value'))
    fireEvent.change(field('Override 1 value'), { target: { value: '230000' } })
    fireEvent.blur(field('Override 1 value'))
    await waitFor(() => expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(true))
    expect(onApplyOverrides).not.toHaveBeenCalled()
  })

  it('Apply hands the overrides and the changed inputs up, and renders only with overrides present', async () => {
    const { onApplyOverrides } = mount('/taxes?whatif=sale%3A7%3A40', { definitions: DEFS })
    await screen.findByText('Total tax change')
    await formReady()
    expect(screen.queryByRole('button', { name: /^Apply \d+ override/ })).toBeNull()
    fireEvent.click(addOverride())
    fireEvent.change(keyPicker(), { target: { value: 'annual_salary' } })
    fireEvent.focus(field('Override 1 value'))
    fireEvent.change(field('Override 1 value'), { target: { value: '210000' } })
    fireEvent.blur(field('Override 1 value'))
    await waitFor(() => expect(lastBody()?.overrides).toEqual({ annual_salary: '210000' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Apply 1 override to 2024' }))
    expect(onApplyOverrides).toHaveBeenCalledWith({ annual_salary: '210000' }, resultFixture().changed_inputs, expect.any(HTMLButtonElement))
  })

  it('defaultOpen mounts the card open with no toggle and loads its feeds at once', async () => {
    mount('/taxes', { defaultOpen: true })
    // The What-if tab IS the sandbox (2026-09-13 polish spec §8): no Open/Close gate, and the
    // eyebrow reads like the tab (audit C2).
    expect(screen.queryByRole('button', { name: /^(Open|Close) what-if$/ })).toBeNull()
    expect(screen.getByRole('heading', { name: /What-if — 2024/ })).toBeTruthy()
    await waitFor(() => expect(addSale()).toBeTruthy())
    expect(vi.mocked(fetchHoldings)).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Reset to actual' })).toBeTruthy()
  })

  it('degrades to a note when a 2xx what-if body has no delta or summary halves', async () => {
    // Same class as TryItPanel's: a 200 whose body this card cannot draw threw during render, and
    // because the What-if tab mounts the card open (spec §8) RouteBoundary took the whole Taxes
    // route down with it — tabs gone, reload no help (lane V, 2026-09-13).
    vi.mocked(runWhatIf).mockResolvedValue({} as unknown as WhatIfOut)
    mount('/taxes?whatif=sale%3A7%3A40', { definitions: DEFS })
    await waitFor(() => expect(vi.mocked(runWhatIf)).toHaveBeenCalled())
    expect(
      await screen.findByText(/Preview unavailable — the server answered without the two halves/),
    ).toBeTruthy()
    // The card survives: its heading, its Reset and its sale form are all still on screen, and
    // Apply is withheld because there is no payload to write from.
    expect(screen.getByRole('heading', { name: /What-if — 2024/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reset to actual' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Apply \d+ override/ })).toBeNull()
  })
})

describe('WhatIfPanel — an ESPP leg sells a slice on a day (2026-12-06 spec §9)', () => {
  // "Today" is in 2031 and so is the what-if year, so the default day is today. The file's lot 3
  // (invented): 30 shares bought Feb 28, 2026 at $85.00 from a $100.00 subscription price.
  const arrive = async (entry = '/taxes?whatif=espp%3A3%3A150.00000') => {
    setServerToday('2031-03-10')
    mount(entry, { year: 2031 })
    await formReady()
  }

  it('prefills the whole lot and the default day, writes only what moved, and drops it again', async () => {
    await arrive()
    const shares = field('ESPP sale 1 shares')
    const day = field('ESPP sale 1 date')
    expect(shares.value).toBe('30')
    expect(shares.placeholder).toBe('whole lot')
    expect(day.value).toBe('2031-03-10')

    fireEvent.change(shares, { target: { value: '12.5' } })
    fireEvent.blur(shares)
    fireEvent.change(day, { target: { value: '2031-06-02' } })
    await waitFor(() => expect(url()).toBe('/taxes?whatif=espp%3A3%3A150.00000%3A12.5%3A2031-06-02'))
    await waitFor(() =>
      expect(lastBody()?.espp_sales).toEqual([
        { lot_id: 3, sale_price: '150.00000', shares: '12.5', sale_date: '2031-06-02' },
      ]),
    )

    // Back on the defaults — the lot's own count, the default day — the leg is what it was.
    fireEvent.change(shares, { target: { value: '30' } })
    fireEvent.blur(shares)
    fireEvent.change(day, { target: { value: '2031-03-10' } })
    await waitFor(() => expect(url()).toBe('/taxes?whatif=espp%3A3%3A150.00000'))
  })

  it("refuses more shares than the lot holds, in the oversell 422's shape", async () => {
    await arrive()
    const before = url()
    fireEvent.change(field('ESPP sale 1 shares'), { target: { value: '31' } })
    fireEvent.blur(field('ESPP sale 1 shares'))
    expect(screen.getByRole('alert').textContent).toContain(
      'Lot Feb 28, 2026: selling 31 shares — only 30 in the lot',
    )
    expect(url()).toBe(before)
  })

  it('drops a typed share count when the leg moves to another lot', async () => {
    vi.mocked(fetchLots).mockResolvedValue({
      ...lotsFixture(),
      lots: [lot(3, '2026-02-28', false), lot(5, '2025-08-29', false)],
    })
    await arrive('/taxes?whatif=espp%3A3%3A150.00000%3A12.5')
    fireEvent.change(screen.getByLabelText('ESPP lot'), { target: { value: '5' } })
    await waitFor(() => expect(url()).toBe('/taxes?whatif=espp%3A5%3A150.00000'))
  })

  it('names the sale day and the adjusted basis on each ESPP leg', async () => {
    // 12.5 sh × $150.00 = $1,875.00. Qualifying (more than 2 years after the grant, 1 after the
    // purchase), so the ordinary income is the lesser of the gain, 1,875.00 − 12.5 × 85.00 = 812.50,
    // and the grant-date discount, 12.5 × 15 % × 100.00 = 187.50. Adjusted basis 1,062.50 + 187.50 =
    // 1,250.00; capital gain 1,875.00 − 1,250.00 = 625.00.
    vi.mocked(runWhatIf).mockResolvedValue(
      resultFixture({
        espp_sale_details: [
          {
            lot_id: 3,
            purchase_date: '2026-02-28',
            shares: '12.5000',
            sale_price: '150.00000',
            proceeds: '1875.00',
            ordinary_income: '187.50',
            capital_gain: '625.00',
            term: 'long',
            disposition: 'qualifying',
            warnings: [],
            sale_date: '2031-06-02',
            adjusted_basis: '1250.00',
          },
        ],
      }),
    )
    await arrive('/taxes?whatif=espp%3A3%3A150.00000%3A12.5%3A2031-06-02')
    const section = (await screen.findByRole('heading', { name: 'ESPP legs' })).closest('.tax-section') as HTMLElement
    expect(within(section).getByRole('region', { name: 'ESPP legs' }).tabIndex).toBe(0)
    expect(within(section).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Lot',
      'Sale date',
      'Shares',
      'Sale price',
      'Proceeds',
      'Ordinary income',
      'Adjusted basis',
      'Capital gain',
      'Term',
      'Disposition',
    ])
    expect(within(section).getAllByRole('cell').map((c) => c.textContent)).toEqual([
      'Feb 28, 2026',
      'Jun 2, 2031',
      '12.5',
      '$150.00',
      '$1,875.00',
      '$187.50',
      '$1,250.00',
      '$625.00',
      'long',
      'qualifying',
    ])
  })

  // Lane E2: one lot may sell in several legs — 4 shares now, 6 after the qualifying day — and the
  // server refuses only when a lot's legs sum past what it holds. Nothing here keys a leg by its lot.
  it('keeps two legs of ONE lot through the URL, the form, the body and the legs table', async () => {
    const detail = (shares: string, saleDate: string, proceeds: string) => ({
      lot_id: 3,
      purchase_date: '2026-02-28',
      shares,
      sale_price: '150.00000',
      proceeds,
      ordinary_income: '0.00',
      capital_gain: '0.00',
      term: 'long' as const,
      disposition: 'qualifying' as const,
      warnings: [],
      sale_date: saleDate,
      adjusted_basis: '0.00',
    })
    vi.mocked(runWhatIf).mockResolvedValue(
      resultFixture({
        espp_sale_details: [detail('4.0000', '2031-03-10', '600.00'), detail('6.0000', '2031-09-02', '900.00')],
      }),
    )
    await arrive('/taxes?whatif=espp%3A3%3A150.00000%3A4&whatif=espp%3A3%3A150.00000%3A6%3A2031-09-02')

    // Both legs, each on lot 3, each with its own slice and day.
    const selects = screen.getAllByLabelText('ESPP lot') as HTMLSelectElement[]
    expect(selects.map((select) => select.value)).toEqual(['3', '3'])
    expect(field('ESPP sale 1 shares').value).toBe('4')
    expect(field('ESPP sale 2 shares').value).toBe('6')
    expect(field('ESPP sale 1 date').value).toBe('2031-03-10')
    expect(field('ESPP sale 2 date').value).toBe('2031-09-02')
    await waitFor(() =>
      expect(lastBody()?.espp_sales).toEqual([
        { lot_id: 3, sale_price: '150.00000', shares: '4' },
        { lot_id: 3, sale_price: '150.00000', shares: '6', sale_date: '2031-09-02' },
      ]),
    )
    const section = (await screen.findByRole('heading', { name: 'ESPP legs' })).closest('.tax-section') as HTMLElement
    expect(within(section).getAllByRole('row')).toHaveLength(3) // the header and both legs

    // An edit to one leg leaves the other where it was.
    fireEvent.change(field('ESPP sale 1 shares'), { target: { value: '5' } })
    fireEvent.blur(field('ESPP sale 1 shares'))
    await waitFor(() =>
      expect(url()).toBe('/taxes?whatif=espp%3A3%3A150.00000%3A5&whatif=espp%3A3%3A150.00000%3A6%3A2031-09-02'),
    )
    // Removing the first leg keeps the second, on its own lot and day.
    fireEvent.click(screen.getByRole('button', { name: 'Remove ESPP sale 1' }))
    await waitFor(() => expect(url()).toBe('/taxes?whatif=espp%3A3%3A150.00000%3A6%3A2031-09-02'))
    expect(field('ESPP sale 1 shares').value).toBe('6')
  })

  it('adds a second leg on a lot that already has one — a sold-in-parts lot never blocks Add', async () => {
    await arrive()
    expect(addEsppSale().disabled).toBe(false)
    fireEvent.click(addEsppSale())
    await waitFor(() =>
      expect(url()).toBe('/taxes?whatif=espp%3A3%3A150.00000&whatif=espp%3A3%3A150.00000'),
    )
    expect((screen.getAllByLabelText('ESPP lot') as HTMLSelectElement[]).map((select) => select.value)).toEqual([
      '3',
      '3',
    ])
  })

  it("prints a leg's out-of-year sentence with the other warnings, in the server's words, once", async () => {
    const outOfYear = "Lot 3 sells on Sep 3, 2032 — in 2032; this what-if counts it in 2031's return."
    vi.mocked(runWhatIf).mockResolvedValue(
      resultFixture({
        espp_sale_details: [
          {
            lot_id: 3,
            purchase_date: '2026-02-28',
            shares: '30.0000',
            sale_price: '150.00000',
            proceeds: '4500.00',
            ordinary_income: '450.00',
            capital_gain: '1500.00',
            term: 'long',
            disposition: 'qualifying',
            warnings: [outOfYear],
            sale_date: '2032-09-03',
            adjusted_basis: '3000.00',
          },
        ],
        // The server copies each leg's warnings into the response's own list.
        warnings: [outOfYear],
      }),
    )
    // A day past the what-if year is the reader's to pick: the box takes it, unclamped.
    await arrive('/taxes?whatif=espp%3A3%3A150.00000%3A%3A2032-09-03')
    expect(field('ESPP sale 1 date').value).toBe('2032-09-03')
    const note = await screen.findByText(outOfYear)
    expect(note.closest('.tax-warnings')).not.toBeNull()
    expect(screen.getAllByText(outOfYear)).toHaveLength(1)
  })
})
