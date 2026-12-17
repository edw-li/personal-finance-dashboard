import { undoBatch } from '../api/lifecycle'
import ToastProvider from '../components/ToastProvider'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import type {
  EsppLotOut,
  EsppLotsResponse,
  EsppModelerOut,
  EsppModelerPeriod,
  EsppOfferingOut,
  EsppPeriodOut,
} from '../types/api'
import { clearSnapshots, getSnapshot, setSnapshot } from '../api/snapshotCache'
import EsppPage from './EsppPage'
import { expectInDocumentOrder } from '../testing/domOrder'
import {
  ACME_AUG_LOT,
  ACME_BARS,
  ACME_LOTS,
  ACME_MODELER_2031,
  ACME_MODELER_2032,
  ACME_MODELER_2032_RESET,
  ACME_OFFERING,
  ACME_RATE_PERIOD,
  ACME_RESET_WARNING,
  ACME_ROW_AUG_2031,
  ACME_ROW_AUG_2032,
  ACME_ROW_FEB_2031,
  ACME_ROW_FEB_2032,
  HOLIDAY_OFFERING,
} from '../testing/esppPolicyFixtures'

// Every request is stubbed. echarts needs a real canvas and is NEVER rendered in jsdom (house
// law): since the 2026-09-07 visuals this page mounts two ChartCards, and two live echarts
// instances per render made this file's waitFors flake under a full parallel run. What those
// charts draw is pinned in src/components/espp/*.test.* and src/pages/EsppPage.charts.test.tsx.
vi.mock('../components/EChart', async () => {
  const { createElement } = await import('react')
  return {
    default: ({ option, ariaLabel }: {
      option: { xAxis?: { data?: unknown[] } }
      ariaLabel?: string
    }) =>
      createElement('div', {
        'data-testid': 'echart',
        // The house sentence each ChartCard mount carries (F11) — what getByLabelText finds.
        'aria-label': ariaLabel,
        // '|', not ',': formatDate emits "Feb 27, 2024", so a comma join could not be split back.
        'data-categories': (option.xAxis?.data ?? []).join('|'),
      }),
  }
})
vi.mock('../api/espp', () => ({
  fetchLots: vi.fn(),
  createLot: vi.fn(),
  updateLot: vi.fn(),
  deleteLot: vi.fn(),
  fetchOfferings: vi.fn(),
  createOffering: vi.fn(),
  updateOffering: vi.fn(),
  deleteOffering: vi.fn(),
  createPeriod: vi.fn(),
  updatePeriod: vi.fn(),
  deletePeriod: vi.fn(),
  fetchModeler: vi.fn(),
  fetchPeriods: vi.fn(),
  updateLotLogged: vi.fn(),
  updateOfferingLogged: vi.fn(),
  updatePeriodLogged: vi.fn(),
}))
// The offerings panel's "use close" chip reads the employer's daily bars — one lazy call
// off the lots payload's ticker.
vi.mock('../api/prices', () => ({
  fetchPriceHistory: vi.fn(),
}))
import {
  createLot,
  createOffering,
  createPeriod,
  deleteLot,
  deleteOffering,
  deletePeriod,
  fetchLots,
  fetchModeler,
  fetchOfferings,
  fetchPeriods,
  updateLot,
  updateLotLogged,
  updateOffering,
  updateOfferingLogged,
  updatePeriod,
  updatePeriodLogged,
} from '../api/espp'
import { fetchPriceHistory } from '../api/prices'

// --- fixtures -------------------------------------------------------------------------
// The priced lot is the sheet's own numbers (plan §Workbook reference, sanctioned for
// golden fixtures). The SOLD rows are invented: no real lot has ever been sold, and the
// badge branch still has to be pinned.

function lot(over: Partial<EsppLotOut> = {}): EsppLotOut {
  return {
    id: 1,
    purchase_date: '2024-02-29',
    qualifying_date: '2025-09-01',
    shares: '260.0000',
    subscription_price: '48.50900',
    purchase_fmv: '79.11200',
    purchase_price: '41.23265',
    sold_date: null,
    sold_price: null,
    notes: null,
    cost_basis: '10720.49',
    market_value: '44540.60',
    gain_amount: '33820.11',
    gain_pct: '3.154717',
    qualified: true,
    days_until_qualified: 0,
    is_sold: false,
    ...over,
  }
}

// Qualified (its qualifying date is behind us), a countdown row, and both sold branches.
const qualifiedLot = lot()
const countdownLot = lot({
  id: 4,
  purchase_date: '2025-08-29',
  qualifying_date: '2026-08-29',
  shares: '241.0000',
  purchase_fmv: '174.18000',
  cost_basis: '9937.07',
  market_value: '41285.71',
  gain_amount: '31348.64',
  qualified: false,
  days_until_qualified: 13,
})
const soldQualifiedLot = lot({
  id: 2,
  purchase_date: '2024-08-30',
  shares: '255.0000',
  sold_date: '2025-10-15',
  sold_price: '120.00000',
  cost_basis: '10514.33',
  market_value: '30600.00',
  gain_amount: '20085.67',
  gain_pct: '1.910315',
  qualified: true,
  days_until_qualified: null,
  is_sold: true,
})
const soldUnqualifiedLot = lot({
  id: 3,
  purchase_date: '2025-02-28',
  qualifying_date: '2026-02-28',
  shares: '274.0000',
  purchase_fmv: '124.80000',
  sold_date: '2025-11-03',
  sold_price: '110.00000',
  cost_basis: '11297.75',
  market_value: '30140.00',
  gain_amount: '18842.25',
  gain_pct: '1.667789',
  qualified: false,
  days_until_qualified: null,
  is_sold: true,
})

function lotsResponse(over: Partial<EsppLotsResponse> = {}): EsppLotsResponse {
  return {
    espp_ticker: 'NVDA',
    current_price: '171.3100',
    quoted_at: '2026-08-15T20:00:00Z',
    lots: [qualifiedLot, soldQualifiedLot, soldUnqualifiedLot, countdownLot],
    // The server's own sums over those four rows (2026-09-07 spec §3.2): the two unsold lots
    // in `held`, the two realized ones in `sold`. Nothing here is re-derived on the client.
    totals: {
      held: {
        lots: 2, shares: '501.0000', cost_basis: '20657.56', fmv_value: '62546.50',
        market_value: '85826.31', gain_amount: '65168.75', gain_pct: '3.154717',
        bargain_element: '41888.94', lookback_component: '38243.49', discount_component: '3645.45',
        appreciation: '23279.81', avg_paid: '41.23265',
      },
      sold: { lots: 2, shares: '529.0000', cost_basis: '21812.08', proceeds: '60740.00', gain_amount: '38927.92' },
    },
    ...over,
  }
}

// The 2023 enrollment: one offering covering both 2024 periods, at the 5dp price the
// lots carry.
const septOffering: EsppOfferingOut = {
  id: 1,
  offering_start: '2023-09-01',
  subscription_price: '48.50900',
  notes: null,
}

// The STORED half of the 2024 plan — what the modeler's PATCH path writes back.
const storedPeriod: EsppPeriodOut = {
  id: 1,
  label: '1H24',
  period_start: '2023-09-01',
  period_end: '2024-02-29',
  semi_annual_base: '60000.00',
  additional_payments: '0.00',
  contribution_pct: '0.140000000',
}

// Two rows, one of each kind: a stored period and the derived slot-filler that finishes
// the year (id null, stored false — it materializes only when its cells are saved).
const storedRow: EsppModelerPeriod = {
  ...storedPeriod,
  stored: true,
  subscription_price: '48.50900',
  offering_start: '2023-09-01',
  eligible_earnings: '60000.00',
  contribution: '8400.00',
  available: '8400.00',
  purchase_price: '41.23265',
  shares_before_limit: '203',
  unused_25k: '25000.00',
  max_shares_25k: '515',
  over_limit: false,
  shares: '203',
  cost: '8370.22',
  carry_forward_out: '29.78',
  refund: '0.00',
  value_25k: '9847.00',
}
const derivedRow: EsppModelerPeriod = {
  id: null,
  stored: false,
  label: 'Mar–Aug 2024',
  period_start: '2024-03-01',
  period_end: '2024-08-30',
  semi_annual_base: '60000.00',
  additional_payments: '0.00',
  contribution_pct: '0.140000000',
  subscription_price: '48.50900',
  offering_start: '2023-09-01',
  eligible_earnings: '60000.00',
  contribution: '8412.00',
  available: '8441.78',
  purchase_price: '41.50000',
  shares_before_limit: '203',
  unused_25k: '15153.00',
  max_shares_25k: '187',
  over_limit: true,
  shares: '187',
  cost: '7760.50',
  carry_forward_out: '0.00',
  refund: '681.28',
  value_25k: '9070.13',
}

function modelerResponse(over: Partial<EsppModelerOut> = {}): EsppModelerOut {
  return {
    year: 2024,
    espp_ticker: 'NVDA',
    // Legacy field, stale-tab armor only — the UI reads the two source fields below.
    price_source: 'latest_price',
    subscription_source: 'offering',
    fmv_source: 'latest_price',
    quoted_at: '2026-08-15T20:00:00Z',
    // null: nothing was overridden, so there is no echo — and the knob boxes are never
    // seeded from it anyway (spec §6.2).
    subscription_price: null,
    purchase_fmv: '171.00000',
    carry_forward: '0.00',
    // 10, not the plan's usual 15: a hint that printed a hardcoded 15 would then be visibly
    // wrong rather than accidentally right.
    discount_pct: '0.100000',
    available_years: [2024, 2025],
    warnings: [],
    periods: [storedRow, derivedRow],
    totals: {
      total_25k_value: '18917.13',
      out_of_pocket_cost: '16130.72',
      fmv_of_shares: '19200.00',
      remaining_25k: '6082.87',
      // The chain's own sums (spec §3.3): 203 + 187 shares, 8400.00 + 8412.00 contributed,
      // and the derived row's refund.
      total_shares: '390',
      total_contribution: '16812.00',
      total_refund: '681.28',
    },
    ...over,
  }
}

// A totals block that is visibly not the fixture's, for the overlap tests below.
function totalsUsing(used: string): EsppModelerOut {
  return modelerResponse({
    totals: {
      total_25k_value: used,
      out_of_pocket_cost: '16130.72',
      fmv_of_shares: '19200.00',
      remaining_25k: '6082.87',
      total_shares: '390',
      total_contribution: '16812.00',
      total_refund: '681.28',
    },
  })
}

// --- helpers --------------------------------------------------------------------------

// A promise this file settles by hand — the only way to hold two modeler runs in flight
// at once and choose which one answers first (TaxesPage.test.tsx's helper).
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const type = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } })

// "Subscription price" labels BOTH the offerings form and the modeler knob, so the two
// cards are addressed by their own headings and everything inside is scoped with `within`.
const cardFor = (heading: RegExp) =>
  screen.getByRole('heading', { name: heading }).closest('section') as HTMLElement
const offeringsCard = () => cardFor(/Subscription offerings/)
const modelerCard = () => cardFor(/Purchase model/)
// A modeler row, found through the one label only it carries.
const rowFor = (label: string) =>
  screen.getByLabelText(`${label} semi-annual base`).closest('tr') as HTMLTableRowElement

function openLot() {
  if (!screen.queryByRole('button', { name: 'Add lot' })) fireEvent.click(screen.getByRole('button', { name: /^\+ Add Lot/ }))
}
function fillNewLot() {
  openLot()
  type('Purchase date', '2026-02-27')
  type('Qualifying date', '2027-02-27')
  type('Shares', '100')
  type('Subscription', '150.00')
  type('FMV', '160.00')
}

vi.mock('../api/lifecycle', () => ({ undoBatch: vi.fn().mockResolvedValue({}) }))

const confirmSpy = vi.spyOn(window, 'confirm')

it('focuses a newly created offering after its list reloads', async () => {
  vi.mocked(fetchOfferings).mockResolvedValueOnce([]).mockResolvedValueOnce([septOffering])
  vi.mocked(createOffering).mockResolvedValueOnce(septOffering)
  renderPage('/espp?section=lots')
  fireEvent.click(await screen.findByRole('button', { name: '+ Add Offering' }))
  type('Offering start', '2023-09-01')
  type('Subscription price', '150')
  fireEvent.click(screen.getByRole('button', { name: 'Add offering' }))
  const edit = await screen.findByRole('button', { name: 'Edit offering from Sep 1, 2023' })
  await waitFor(() => expect(document.activeElement).toBe(edit))
  expect(edit.closest('tr')?.hasAttribute('data-flash')).toBe(true)
})

it('focuses the missing partner of a lot sale', async () => {
  renderPage('/espp?section=lots')
  await screen.findByLabelText('Purchase date')
  fillNewLot()
  type('Sold date', '2027-01-01')
  const add = screen.getByRole('button', { name: 'Add lot' })
  add.focus()
  fireEvent.click(add)
  await waitFor(() => expect(document.activeElement).toBe(field('Sold price')))
  expect(createLot).not.toHaveBeenCalled()
})

it('reveals a lot editor and returns Escape to the same row', async () => {
  renderPage('/espp?section=lots')
  const edit = (await screen.findAllByRole('button', { name: /^Edit lot from/ })).at(-1)!
  fireEvent.click(edit)
  await waitFor(() => expect(document.activeElement).toBe(field('Purchase date')))
  expect(edit.closest('tr')?.getAttribute('aria-current')).toBe('true')
  fireEvent.keyDown(field('Purchase date'), { key: 'Escape' })
  expect(document.activeElement).toBe(edit)
})

it('restores a deleted lot with its original id after the reload', async () => {
  vi.mocked(fetchLots).mockResolvedValueOnce(lotsResponse())
    .mockResolvedValueOnce(lotsResponse({ lots: [] }))
    .mockResolvedValueOnce(lotsResponse())
  render(<ToastProvider><MemoryRouter initialEntries={['/espp?section=lots']}><EsppPage /></MemoryRouter></ToastProvider>)
  const remove = (await screen.findAllByRole('button', { name: /^Delete lot from/ }))[0]
  const id = remove.closest('tr')?.getAttribute('data-lot-id')
  remove.focus()
  fireEvent.click(remove)
  const undo = await screen.findByRole('button', { name: 'Undo' })
  expect(screen.queryByRole('button', { name: /^Delete lot from/ })).toBeNull()
  fireEvent.click(undo)
  await waitFor(() => expect(document.querySelector(`[data-lot-id="${id}"]`)?.hasAttribute('data-flash')).toBe(true))
  expect(undoBatch).toHaveBeenCalledWith('lot-batch')
  expect(createLot).not.toHaveBeenCalled()
  // The restored row's kebab: Delete sat in its menu (2026-12-16 secondary tabs UX spec §3.2).
  expect(document.activeElement).toBe(document.querySelector(`[data-lot-id="${id}"] [data-row-more]`))
})

it('restores the exact offering through its batch after its list reloads', async () => {
  vi.mocked(fetchOfferings).mockResolvedValueOnce([septOffering]).mockResolvedValueOnce([]).mockResolvedValueOnce([septOffering])
  render(<ToastProvider><MemoryRouter initialEntries={['/espp?section=lots']}><EsppPage /></MemoryRouter></ToastProvider>)
  const remove = await screen.findByRole('button', { name: 'Delete offering from Sep 1, 2023' })
  remove.focus()
  fireEvent.click(remove)
  await screen.findByRole('button', { name: 'Undo' })
  expect(screen.queryByRole('button', { name: 'Edit offering from Sep 1, 2023' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  await waitFor(() => expect(document.querySelector('[data-offering-id="1"]')?.hasAttribute('data-flash')).toBe(true))
  expect(undoBatch).toHaveBeenCalledWith('offering-batch')
  expect(createOffering).not.toHaveBeenCalled()
  // The restored row's kebab: Delete sat in its menu (2026-12-16 secondary tabs UX spec §3.2).
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions for offering from Sep 1, 2023' }))
})

it('puts Reset progress on its own button and restores the period batch', async () => {
  const pending = deferred<{ batchId: string | null }>()
  vi.mocked(deletePeriod).mockReturnValueOnce(pending.promise)
  render(<ToastProvider><MemoryRouter initialEntries={['/espp?section=purchase']}><EsppPage /></MemoryRouter></ToastProvider>)
  const reset = await screen.findByRole('button', { name: 'Reset 1H24 to derived values' })
  fireEvent.click(reset)
  expect(reset.getAttribute('aria-busy')).toBe('true')
  const save = screen.getByRole('button', { name: 'Recalculate preview' })
  expect(save.getAttribute('aria-busy')).toBeNull()
  expect(save.getAttribute('aria-disabled')).toBe('true')
  await act(async () => pending.resolve({ batchId: 'period-batch' }))
  await screen.findByText('Reset the 1H24 purchase period')
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  await screen.findByText('Restored the 1H24 purchase period')
  expect(undoBatch).toHaveBeenCalledWith('period-batch')
  expect(createPeriod).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Reset 1H24 to derived values' }))
})

it('keeps a refused period reset visible and reports the server sentence', async () => {
  vi.mocked(deletePeriod).mockRejectedValueOnce(new ApiError('This purchase period changed; reload it first.', 409))
  render(<ToastProvider><MemoryRouter initialEntries={['/espp?section=purchase']}><EsppPage /></MemoryRouter></ToastProvider>)
  const reset = await screen.findByRole('button', { name: 'Reset 1H24 to derived values' })
  reset.focus()
  fireEvent.click(reset)
  await screen.findByText('This purchase period changed; reload it first.')
  expect(reset.closest('tr')?.hasAttribute('data-leaving')).toBe(false)
  expect(document.activeElement).toBe(reset)
  expect(reset.getAttribute('aria-disabled')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
})

// Every render goes through a router: each unsold lot row carries a "Model sale →" <Link>
// into the what-if card, and a Link has no meaning outside one.
const renderPage = (entry = '/espp') => render(<MemoryRouter initialEntries={[entry]}><EsppPage /></MemoryRouter>)

// The detail half of the house's load-failure sentence for a 503 (motion spec §9).
const SERVER = 'the server had a problem (HTTP 503)'

beforeEach(() => {
  clearSnapshots()
  vi.mocked(fetchLots).mockResolvedValue(lotsResponse())
  vi.mocked(fetchOfferings).mockResolvedValue([septOffering])
  vi.mocked(fetchModeler).mockResolvedValue(modelerResponse())
  // Best-effort since 2026-12-06 spec §7 — the rate checks' list; empty means no checks.
  vi.mocked(fetchPeriods).mockResolvedValue([])
  vi.mocked(fetchPriceHistory).mockResolvedValue({
    ticker: 'NVDA',
    points: [{ d: '2023-09-01', c: '48.509' }],
  })
  vi.mocked(createLot).mockResolvedValue(qualifiedLot)
  vi.mocked(updateLot).mockResolvedValue(qualifiedLot)
  vi.mocked(deleteLot).mockResolvedValue({ batchId: 'lot-batch' })
  vi.mocked(createOffering).mockResolvedValue(septOffering)
  vi.mocked(updateOffering).mockResolvedValue(septOffering)
  vi.mocked(deleteOffering).mockResolvedValue({ batchId: 'offering-batch' })
  vi.mocked(createPeriod).mockResolvedValue(storedPeriod)
  vi.mocked(updatePeriod).mockResolvedValue(storedPeriod)
  vi.mocked(deletePeriod).mockResolvedValue({ batchId: 'period-batch' })
  confirmSpy.mockReturnValue(true)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('EsppPage — frame', () => {
  it('renders its title row through PageFrame, not a hand-rolled page header', async () => {
    renderPage('/espp?section=summary')
    await waitFor(() => expect(fetchLots).toHaveBeenCalled())

    expect(screen.getByRole('heading', { level: 1, name: 'ESPP' })).toBeTruthy()
    // The shell owns the title row now — the page's own header markup is gone.
    expect(document.querySelector('.page-header')).toBeNull()
    expect(document.querySelector('.page-frame-header')).toBeTruthy()
  })

  it('reserves a five-tile headline row while both feeds are in flight, then fills it per feed', async () => {
    let landLots: (value: EsppLotsResponse) => void = () => {}
    let landModeler: (value: EsppModelerOut) => void = () => {}
    vi.mocked(fetchLots).mockReturnValue(new Promise<EsppLotsResponse>((resolve) => { landLots = resolve }))
    vi.mocked(fetchModeler).mockReturnValue(new Promise<EsppModelerOut>((resolve) => { landModeler = resolve }))
    renderPage('/espp?section=summary')

    expect(await screen.findByText('Loading the ESPP headline…')).toBeTruthy()
    expect(document.querySelectorAll('.kpi-row .stat-tile.skeleton-tile').length).toBe(5)
    expect(document.querySelector('.kpi-row')?.classList.contains('kpi-row-5')).toBe(true)

    // The lots land first: four real tiles, the $25k slot still a ghost — same row, same box.
    // 'Unrealized gain', not 'Market value': that one also heads a column of the lots table.
    await act(async () => { landLots(lotsResponse()) })
    await screen.findByText('Unrealized gain')
    expect(document.querySelectorAll('.kpi-row .stat-tile.skeleton-tile').length).toBe(1)

    await act(async () => { landModeler(modelerResponse()) })
    await screen.findByText(/\$25k limit used — 2024/)
    expect(document.querySelector('.skeleton-tile')).toBeNull()
    expect(document.querySelectorAll('.kpi-row')[0].querySelectorAll('.stat-tile').length).toBe(5)
  })
})

describe('EsppPage — lots', () => {
  it('renders server metrics, the quote header and every disposition badge', async () => {
    renderPage('/espp?section=lots')

    // Server values, rendered — nothing is re-derived here.
    expect(await screen.findByText('$10,720.49')).toBeTruthy()
    expect(screen.getByText('$44,540.60')).toBeTruthy()
    expect(screen.getByText('$33,820.11')).toBeTruthy()
    // Both unsold lots were bought at the same 85% price, so they share a gain % — the
    // realized rows carry their own. FOUR, not two, since 2026-09-07: the held totals row and
    // the strip's Unrealized gain delta print the same ratio (65,168.75 / 20,657.56 rounds to
    // the same 1dp), which is exactly the agreement the strip exists to show.
    expect(screen.getAllByText('+315.5%')).toHaveLength(4)
    expect(screen.getByText('+166.8%')).toBeTruthy()
    // Date-only rendering of the quote instant (Plan 4 note: the UI compares dates only,
    // and this line does not even do that — it just says when).
    expect(screen.getByText('NVDA · $171.31 · as of Aug 15, 2026')).toBeTruthy()

    expect(screen.getByText('Qualified')).toBeTruthy()
    expect(screen.getByText('Qualifying in 13 days')).toBeTruthy()
    expect(screen.getByText('Sold (qualified)')).toBeTruthy()
    expect(screen.getByText('Sold (unqualified)')).toBeTruthy()
  })

  it('points the lots hint at the plan discount rather than a hardcoded 85%', async () => {
    renderPage('/espp?section=lots')
    // The discount is a Settings figure the server prices with; a page that hardcoded the
    // complement of 15 would quietly lie for anyone on another plan.
    const hint = await screen.findByText(/Leave the purchase price blank/)
    expect(hint.textContent).toContain(
      'the lower of subscription price and purchase FMV, less the plan discount, rounded up to the cent (Settings → Plan assumptions)',
    )
    expect(hint.textContent).not.toContain('85%')
  })

  it('links every UNSOLD lot into the what-if card, and never a sold one', async () => {
    renderPage('/espp?section=lots')
    await screen.findByText('$10,720.49')

    // One per unsold row, each an espp entry naming its own lot id in the sandbox grammar
    // (2026-09-03 planning-sandboxes spec §6) — no price, so the card prefills the lots
    // table's own quote. The fixture holds two unsold lots (1 and 4) and two sold (2 and 3).
    const links = screen.getAllByRole('link', { name: 'Model sale →' })
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '/taxes?whatif=espp%3A1',
      '/taxes?whatif=espp%3A4',
    ])

    // A sold lot 409s at the endpoint (a disposition cannot be modelled twice), so its row
    // is not offered the door at all — Edit and Delete are its whole action rank.
    const soldRow = screen.getByText('Sold (unqualified)').closest('tr') as HTMLTableRowElement
    expect(within(soldRow).queryByRole('link')).toBeNull()
    expect(within(soldRow).getByRole('button', { name: /^Edit lot/ })).toBeTruthy()
  })

  it('renders "—" for the market columns when the ticker link dangles', async () => {
    vi.mocked(fetchLots).mockResolvedValue(
      lotsResponse({
        current_price: null,
        quoted_at: null,
        lots: [
          lot({ market_value: null, gain_amount: null, gain_pct: null }),
        ],
      }),
    )
    renderPage('/espp?section=lots')

    expect(await screen.findByText('$10,720.49')).toBeTruthy() // cost basis survives
    expect(screen.getByText('NVDA — no live quote; market values are unavailable.')).toBeTruthy()
    // price / market value / gain $ / gain %
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(4)
  })

  it('omits purchase_price from the add-lot POST when the field is left blank', async () => {
    renderPage('/espp?section=lots')
    await screen.findByText('$10,720.49')

    fillNewLot()
    fireEvent.click(screen.getByRole('button', { name: 'Add lot' }))

    await waitFor(() => expect(vi.mocked(createLot)).toHaveBeenCalledTimes(1))
    const body = vi.mocked(createLot).mock.calls[0][0]
    // The server derives 0.85 x min(sub, fmv) when the key is ABSENT — not when it is
    // present and empty (that 422s on Decimal('')).
    expect(Object.keys(body)).not.toContain('purchase_price')
    expect(body).toEqual({
      purchase_date: '2026-02-27',
      qualifying_date: '2027-02-27',
      shares: '100',
      subscription_price: '150.00',
      purchase_fmv: '160.00',
      notes: null,
    })
    // The table is reloaded so the derived price and the metrics arrive.
    await waitFor(() => expect(vi.mocked(fetchLots)).toHaveBeenCalledTimes(2))
  })

  it('closes the lot dialog after a save and clears its fields', async () => {
    renderPage('/espp?section=lots')
    await screen.findByText('$10,720.49')

    fillNewLot()
    fireEvent.click(screen.getByRole('button', { name: 'Add lot' }))

    await waitFor(() => expect(vi.mocked(createLot)).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Add lot' })).toBeNull())
    openLot()
    expect(field('Purchase date').value).toBe('')
  })

  it('sends a typed purchase price, and blanking it on an edit re-derives the default', async () => {
    renderPage('/espp?section=lots')
    await screen.findByText('$10,720.49')

    fillNewLot()
    type('Purchase price', '127.50')
    fireEvent.click(screen.getByRole('button', { name: 'Add lot' }))
    await waitFor(() => expect(vi.mocked(createLot)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createLot).mock.calls[0][0].purchase_price).toBe('127.50')

    // Edit the qualified lot and clear its price: on PATCH an explicit null is the
    // documented re-derive (the one null the server does NOT treat as a no-op).
    const editLot = screen.getByRole('button', { name: 'Edit lot from Feb 29, 2024' })
    await waitFor(() => expect(editLot.getAttribute('aria-disabled')).not.toBe('true'))
    fireEvent.click(editLot)
    // kind="plain" over a Numeric(14,5): the stored 5dp string stands as it arrived, where
    // a money echo would have rounded it on screen to "$41.23".
    expect(field('Purchase price').value).toBe('41.23265')
    type('Purchase price', '')
    fireEvent.click(screen.getByRole('button', { name: 'Save lot' }))

    await waitFor(() => expect(vi.mocked(updateLot)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updateLot).mock.calls[0][0]).toBe(1)
    expect(vi.mocked(updateLot).mock.calls[0][1].purchase_price).toBeNull()
  })

  it('canonicalizes a lot price at the wire boundary, with no blur', async () => {
    renderPage('/espp?section=lots')
    await screen.findByText('$10,720.49')

    fillNewLot()
    type('Subscription', '$85.50')
    fireEvent.click(screen.getByRole('button', { name: 'Add lot' }))

    await waitFor(() => expect(vi.mocked(createLot)).toHaveBeenCalledTimes(1))
    // Typed and clicked, never blurred: the belt at submit()'s trim site, not AmountInput's
    // blur commit, is what keeps a "$" out of a Decimal column.
    expect(vi.mocked(createLot).mock.calls[0][0].subscription_price).toBe('85.50')
  })

  it('leaves an =-expression in a lot price verbatim, flagged, for the server to refuse', async () => {
    renderPage('/espp?section=lots')
    await screen.findByText('$10,720.49')

    fillNewLot()
    const box = field('Subscription')
    fireEvent.change(box, { target: { value: '=1/8' } })
    fireEvent.blur(box)
    // THE kind-scale rule: subscription_price is Numeric(14,5) and the evaluator quantizes
    // to 2dp, so an eighth would commit as 0.13. The box is therefore kind="plain" — it
    // neither evaluates the entry nor rewrites it on blur, shows it verbatim (no money echo
    // to round a 5dp column into a lie), and marks it invalid for the user to see.
    expect(box.value).toBe('=1/8')
    expect(box.getAttribute('aria-invalid')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: 'Add lot' }))
    await waitFor(() => expect(vi.mocked(createLot)).toHaveBeenCalledTimes(1))
    // LotsPanel gates presence only, so the text still travels — and 422s server-side
    // exactly as 'abc' typed into the same box does today. What the belt's
    // { expressions: false } guarantees is that no number nobody typed is invented on the
    // way out (TransactionsPanel's pin, one decimal place further out).
    expect(vi.mocked(createLot).mock.calls[0][0].subscription_price).toBe('=1/8')
  })

  it('PATCHes the lot row with its dates only when they change, and clears BOTH sold fields to un-sell one', async () => {
    renderPage('/espp?section=lots')
    await screen.findByText('$10,720.49')

    fireEvent.click(screen.getByRole('button', { name: 'Edit lot from Feb 29, 2024' }))
    type('Notes', 'ESPP Feb 2024')
    fireEvent.click(screen.getByRole('button', { name: 'Save lot' }))

    await waitFor(() => expect(vi.mocked(updateLot)).toHaveBeenCalledTimes(1))
    // Every column the form owns travels on every save except the two dates, which travel only when they changed (2026-12-06 spec §2): the server re-checks the qualifying date whenever a body carries either.
    expect(vi.mocked(updateLot).mock.calls[0][1]).toEqual({
      shares: '260.0000',
      subscription_price: '48.50900',
      purchase_fmv: '79.11200',
      purchase_price: '41.23265',
      sold_date: null,
      sold_price: null,
      notes: 'ESPP Feb 2024',
    })

    // Un-sell: blanking both boxes has to send an explicit null for EACH. An omitted key
    // is a no-op on PATCH, so a body that dropped them would leave the lot sold.
    // The first save includes its reload; Edit stays inert until the refreshed list lands.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit lot from Aug 30, 2024' }).getAttribute('aria-disabled')).not.toBe('true'))
    fireEvent.click(screen.getByRole('button', { name: 'Edit lot from Aug 30, 2024' }))
    expect(field('Sold date').value).toBe('2025-10-15')
    expect(field('Sold price').value).toBe('120.00000')
    type('Sold date', '')
    type('Sold price', '')
    fireEvent.click(screen.getByRole('button', { name: 'Save lot' }))

    await waitFor(() => expect(vi.mocked(updateLot)).toHaveBeenCalledTimes(2))
    expect(vi.mocked(updateLot).mock.calls[1][0]).toBe(2)
    const body = vi.mocked(updateLot).mock.calls[1][1]
    expect(Object.keys(body)).toContain('sold_date')
    expect(Object.keys(body)).toContain('sold_price')
    expect(body).toEqual({
      shares: '255.0000',
      subscription_price: '48.50900',
      purchase_fmv: '79.11200',
      purchase_price: '41.23265',
      sold_date: null,
      sold_price: null,
      notes: null,
    })
  })

  it('answers a qualifying date behind the purchase date before it reaches the server', async () => {
    renderPage('/espp?section=lots')
    await screen.findByText('$10,720.49')

    fillNewLot()
    type('Qualifying date', '2026-02-26') // one day BEFORE the purchase
    fireEvent.click(screen.getByRole('button', { name: 'Add lot' }))

    // The server's own sentence: it is date-phrased, so it reads as written on screen.
    expect(
      await screen.findByText('qualifying_date must be on or after purchase_date'),
    ).toBeTruthy()
    expect(vi.mocked(createLot)).not.toHaveBeenCalled()
  })

  it('refuses a half-filled sold pair before it reaches the server', async () => {
    renderPage('/espp?section=lots')
    await screen.findByText('$10,720.49')

    fillNewLot()
    type('Sold date', '2026-06-01')
    fireEvent.click(screen.getByRole('button', { name: 'Add lot' }))

    // The server's own sentence — one vocabulary (BracketsEditor's rule).
    expect(
      await screen.findByText('sold_date and sold_price must be set together'),
    ).toBeTruthy()
    expect(vi.mocked(createLot)).not.toHaveBeenCalled()
  })

  it('deletes a lot instantly without a native confirm', async () => {
    renderPage('/espp?section=lots')
    await screen.findByText('$10,720.49')

    expect(confirmSpy).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Delete lot from Feb 29, 2024' }))
    await waitFor(() => expect(vi.mocked(deleteLot)).toHaveBeenCalledWith(1))
    await waitFor(() => expect(vi.mocked(fetchLots)).toHaveBeenCalledTimes(2))
  })

  it('renders a lot 409 verbatim and keeps the typed row', async () => {
    vi.mocked(createLot).mockRejectedValue(
      new ApiError('an espp lot for 2026-02-27 already exists', 409),
    )
    renderPage('/espp?section=lots')
    await screen.findByText('$10,720.49')

    fillNewLot()
    fireEvent.click(screen.getByRole('button', { name: 'Add lot' }))

    expect(await screen.findByText('an espp lot for 2026-02-27 already exists')).toBeTruthy()
    expect(field('Shares').value).toBe('100')
    expect(vi.mocked(fetchLots)).toHaveBeenCalledTimes(1)
  })

  it('offers a retry when the lots load fails', async () => {
    vi.mocked(fetchLots).mockRejectedValueOnce(new ApiError('lots unavailable', 503))
    renderPage('/espp?section=lots')

    // No stale cue on a FIRST load: there is no table on screen to be behind.
    expect(await screen.findByText(`Couldn't load the lots — ${SERVER}`)).toBeTruthy()
    // One banner for the page needs no disambiguating label (motion spec §9).
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('$10,720.49')).toBeTruthy()
    expect(screen.queryByText(`Couldn't load the lots — ${SERVER}`)).toBeNull()
  })

  it('collapses two failed loads into one banner with one Retry', async () => {
    vi.mocked(fetchLots).mockRejectedValueOnce(new ApiError('lots unavailable', 503))
    vi.mocked(fetchOfferings).mockRejectedValueOnce(new ApiError('offerings gone', 404))
    renderPage('/espp?section=lots')
    // One alert, not three: three stacked banners read as three outages.
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(
      "Couldn't load the lots and the offerings — the lots: the server had a problem " +
        '(HTTP 503); the offerings: offerings gone Retry',
    )
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(vi.mocked(fetchLots)).toHaveBeenCalledTimes(2))
    expect(vi.mocked(fetchOfferings)).toHaveBeenCalledTimes(2)
  })

  it('says the table may be behind when a RELOAD fails, and keeps the rows', async () => {
    vi.mocked(fetchLots)
      .mockResolvedValueOnce(lotsResponse())
      .mockRejectedValueOnce(new ApiError('lots unavailable', 503))
    renderPage('/espp?section=lots')
    await screen.findByText('$10,720.49')

    type('Notes', 'half-typed lot')
    fireEvent.click(screen.getByRole('button', { name: 'Delete lot from Feb 29, 2024' }))
    await waitFor(() => expect(vi.mocked(fetchLots)).toHaveBeenCalledTimes(2))

    expect(
      await screen.findByText(
        `Couldn't load the lots — ${SERVER}. Showing earlier data for the lots.`,
      ),
    ).toBeTruthy()
    // ...and it IS still showing them, half-typed row and all.
    expect(screen.getByText('$10,720.49')).toBeTruthy()
    expect(field('Notes').value).toBe('half-typed lot')
  })

  it('prefills the subscription price on purchase-date entry, and never the qualifying date', async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    vi.mocked(fetchOfferings).mockResolvedValue([ACME_OFFERING])
    renderPage('/espp?section=lots')
    // The offerings feed is what the prefill reads — wait for its one row to land.
    await screen.findByText('through Sep 3, 2032')

    openLot()
    type('Purchase date', '2031-08-29')

    // The covering offering's price, verbatim at 5dp (kind="plain", no money echo).
    expect(field('Subscription').value).toBe('104.50000')
    // Rule H counts from the offering's first TRADING day, which only the server knows: the box
    // stays blank, and the server derives the first qualifying day (2026-12-06 spec §2).
    expect(field('Qualifying date').value).toBe('')

    // Prefill, not authority: an edited box is never re-written by a second date change.
    type('Subscription', '50')
    type('Purchase date', '2032-02-27')
    expect(field('Subscription').value).toBe('50')
    expect(field('Qualifying date').value).toBe('')
  })

  it('prefills nothing when no offering covers the purchase date', async () => {
    renderPage('/espp?section=lots')
    await screen.findByText('$10,720.49')
    await waitFor(() => expect(vi.mocked(fetchOfferings)).toHaveBeenCalledTimes(1))

    // Before the earliest enrollment (2023-09-01), so nothing covers it — spec §6.4: no covering
    // offering, no prefill.
    openLot()
    type('Purchase date', '2023-01-15')

    expect(field('Subscription').value).toBe('')
    expect(field('Qualifying date').value).toBe('')
  })

  it('closes the table with the server totals — one row for held lots, one for sold', async () => {
    renderPage('/espp?section=lots')
    await screen.findByText('$10,720.49')
    const rows = document.querySelectorAll('tfoot tr.espp-totals')
    expect(rows.length).toBe(2)
    const held = rows[0].textContent ?? ''
    expect(held).toContain('Held')
    expect(held).toContain('501')
    expect(held).toContain('$20,657.56')
    expect(held).toContain('$85,826.31')
    expect(held).toContain('$65,168.75')
    expect(held).toContain('+315.5%')
    expect(held).toContain('2 held')
    const sold = rows[1].textContent ?? ''
    expect(sold).toContain('Sold')
    expect(sold).toContain('529')
    expect(sold).toContain('$60,740.00')
    expect(sold).toContain('$38,927.92')
    expect(sold).toContain('2 sold')
  })

  it('prints no sold row when nothing has been sold', async () => {
    vi.mocked(fetchLots).mockResolvedValue(
      lotsResponse({
        lots: [qualifiedLot],
        totals: {
          held: lotsResponse().totals!.held,
          sold: { lots: 0, shares: '0.0000', cost_basis: '0.00', proceeds: '0.00', gain_amount: '0.00' },
        },
      }),
    )
    renderPage('/espp?section=lots')
    await screen.findByText('$10,720.49')
    expect(document.querySelectorAll('tfoot tr.espp-totals').length).toBe(1)
  })

  it('attaches the form rules to the boxes they are about, and pins the scroller’s edges', async () => {
    renderPage('/espp?section=lots')
    await screen.findByText('$10,720.49')

    // The blank-price rule sits under Purchase price, not in a paragraph above the form
    // (2026-09-13 polish spec §14; audit C6).
    const blankRule = screen.getByText(/Leave the purchase price blank/)
    expect(blankRule.classList.contains('espp-field-note')).toBe(true)
    expect(blankRule.parentElement?.querySelector('label')?.textContent).toContain('Purchase price')
    // The sold-pair rule sits under Sold date / Sold price.
    const soldRule = screen.getByText(/Sold date and sold price travel together/)
    const pair = soldRule.closest('.espp-sold-pair') as HTMLElement
    expect(pair.contains(screen.getByLabelText('Sold date'))).toBe(true)
    expect(pair.contains(screen.getByLabelText('Sold price'))).toBe(true)
    // One sentence is left above the form: what a sold row is measured against.
    expect(screen.getByText(/A sold lot is measured against its sale price/)).toBeTruthy()

    // Identity left, actions right (spec §7; audit X1: "Model sale →" started 3px past the edge).
    const table = document.querySelector('.espp-scroll .data-table') as HTMLTableElement
    expect(table.querySelector('thead th.col-identity')?.textContent).toBe('Purchased')
    expect(table.querySelector('tbody td.col-identity')).toBeTruthy()
    expect(table.querySelector('tbody td.row-actions')).toBeTruthy()
  })
})

describe('EsppPage — offerings', () => {
  it('keeps lots and offerings together and opens the purchase model separately', async () => {
    renderPage('/espp?section=lots')
    const lots = await screen.findByRole('heading', { name: /^Lots/ })
    const offerings = screen.getByRole('heading', { name: /Subscription offerings/ })
    fireEvent.click(screen.getByRole('tab', { name: 'Purchase model' }))
    const modeler = screen.getByRole('heading', { name: /Purchase model/ })

    // Offerings sit BETWEEN the lots and the modeler they price (spec §5).
    expectInDocumentOrder(lots, offerings, modeler)
  })

  it('lists each offering with its coverage window', async () => {
    vi.mocked(fetchOfferings).mockResolvedValue([
      septOffering,
      { id: 2, offering_start: '2025-09-02', subscription_price: '167.02000', notes: 'reset' },
    ])
    renderPage('/espp?section=lots')
    await screen.findByRole('button', { name: 'Edit offering from Sep 1, 2023' })
    const card = offeringsCard()

    // 5dp prices, verbatim — never a 2dp currency echo over a Numeric(14,5) column.
    expect(within(card).getByText('48.50900')).toBeTruthy()
    expect(within(card).getByText('167.02000')).toBeTruthy()
    // The first offering is closed by the next one; the last runs its two years out.
    expect(within(card).getByText('→ Sep 2, 2025')).toBeTruthy()
    expect(within(card).getByText('through Sep 2, 2027')).toBeTruthy()
  })

  it('offers the first-trading-day close chip and applies it only on click', async () => {
    renderPage('/espp?section=lots')
    const heading = await screen.findByRole('heading', { name: /Subscription offerings/ })
    const card = heading.closest('section') as HTMLElement
    fireEvent.click(screen.getByRole('button', { name: '+ Add Offering' }))
    fireEvent.change(within(card).getByLabelText('Offering start'), {
      target: { value: '2023-09-01' },
    })
    const chip = await within(card).findByText(/first trading day close/)
    expect(chip.textContent).toContain('48.509')
    const priceBox = within(card).getByLabelText('Subscription price') as HTMLInputElement
    expect(priceBox.value).toBe('') // never auto-applied
    fireEvent.click(within(card).getByRole('button', { name: /Use the/ }))
    expect(priceBox.value).toBe('48.509')
  })

  it('never asks for bars without an employer ticker, and offers no chip', async () => {
    vi.mocked(fetchLots).mockResolvedValue(lotsResponse({ espp_ticker: null }))
    renderPage('/espp?section=lots')
    // The bars are a LAZY call off the lots payload's ticker, so wait for that payload.
    await screen.findByText(
      'No ESPP ticker configured — set the espp_ticker setting to price these lots.',
    )
    const card = offeringsCard()

    // No ticker named, nothing to ask for: the chip's whole source is that one call.
    expect(vi.mocked(fetchPriceHistory)).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '+ Add Offering' }))
    fireEvent.change(within(card).getByLabelText('Offering start'), {
      target: { value: '2023-09-01' },
    })
    expect(within(card).queryByText(/first trading day close/)).toBeNull()
  })

  it('posts a canonical price, closes the offering editor and re-runs the model', async () => {
    renderPage('/espp?section=lots')
    await screen.findByRole('heading', { name: /Subscription offerings/ })
    const section = offeringsCard()

    fireEvent.click(screen.getByRole('button', { name: '+ Add Offering' }))
    fireEvent.change(within(section).getByLabelText('Offering start'), {
      target: { value: '2025-09-02' },
    })
    fireEvent.change(within(section).getByLabelText('Subscription price'), {
      target: { value: '$167.02' },
    })
    fireEvent.change(within(section).getByLabelText('Offering notes'), {
      target: { value: 'reset' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add offering' }))

    await waitFor(() => expect(vi.mocked(createOffering)).toHaveBeenCalledTimes(1))
    // Typed and clicked, never blurred: the belt at submit()'s read site is what keeps a
    // "$" out of a Decimal column.
    expect(vi.mocked(createOffering).mock.calls[0][0]).toEqual({
      offering_start: '2025-09-02',
      subscription_price: '167.02',
      notes: 'reset',
    })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Add offering' })).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: '+ Add Offering' }))
    expect((within(section).getByLabelText('Offering start') as HTMLInputElement).value).toBe('')
    // An offering re-prices every period after it, so the chain is re-run.
    await waitFor(() => expect(vi.mocked(fetchOfferings)).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2))
  })

  it('edits an offering through PATCH and deletes it instantly', async () => {
    renderPage('/espp?section=lots')
    await screen.findByRole('button', { name: 'Edit offering from Sep 1, 2023' })
    const section = offeringsCard()

    fireEvent.click(screen.getByRole('button', { name: 'Edit offering from Sep 1, 2023' }))
    const priceBox = within(section).getByLabelText('Subscription price') as HTMLInputElement
    expect(priceBox.value).toBe('48.50900')
    fireEvent.change(priceBox, { target: { value: '48.51' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save offering' }))

    await waitFor(() => expect(vi.mocked(updateOffering)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updateOffering).mock.calls[0][0]).toBe(1)
    expect(vi.mocked(updateOffering).mock.calls[0][1]).toEqual({
      offering_start: '2023-09-01',
      subscription_price: '48.51',
      notes: null,
    })

    // The save holds the row's Delete (busy) until its PATCH chain has settled — a render one
    // step AFTER the call seen above, which the click could beat. A click on a disabled button
    // is dropped: the declined confirm below would then prove nothing, and the accepted one would
    // never reach deleteOffering. Wait for Delete to be live first.
    const deleteButton = () =>
      screen.getByRole('button', { name: 'Delete offering from Sep 1, 2023' }) as HTMLButtonElement
    await waitFor(() => expect(deleteButton().getAttribute('aria-disabled')).not.toBe('true'))

    expect(confirmSpy).not.toHaveBeenCalled()
    fireEvent.click(deleteButton())
    await waitFor(() => expect(vi.mocked(deleteOffering)).toHaveBeenCalledWith(1))
  })

  it('renders an offering 409 verbatim', async () => {
    vi.mocked(createOffering).mockRejectedValue(
      new ApiError('an espp offering starting 2023-09-01 already exists', 409),
    )
    renderPage('/espp?section=lots')
    await screen.findByRole('heading', { name: /Subscription offerings/ })
    const section = offeringsCard()

    fireEvent.click(screen.getByRole('button', { name: '+ Add Offering' }))
    fireEvent.change(within(section).getByLabelText('Offering start'), {
      target: { value: '2023-09-01' },
    })
    fireEvent.change(within(section).getByLabelText('Subscription price'), {
      target: { value: '48.50900' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add offering' }))

    expect(
      await screen.findByText('an espp offering starting 2023-09-01 already exists'),
    ).toBeTruthy()
    // The typed row survives its own rejection.
    expect(
      (within(section).getByLabelText('Subscription price') as HTMLInputElement).value,
    ).toBe('48.50900')
  })

  it('offers the Purchase model view from the empty offerings note', async () => {
    vi.mocked(fetchOfferings).mockResolvedValue([])
    renderPage('/espp?section=lots')
    await screen.findByText(/No offerings yet/)
    // The sentence names the view, and the door beside it opens it (2026-09-13 polish spec §14).
    expect(screen.getByText(/drive the Purchase model view/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open Purchase model' }))
    expect(await screen.findByRole('heading', { name: /Purchase model/ })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Purchase model' }).getAttribute('aria-selected')).toBe('true')
  })
})

describe('EsppPage — modeler', () => {
  it('surfaces the $25k figure at the page top, above the lots (2026-08-31 audit)', async () => {
    renderPage('/espp?section=lots')
    const tile = await screen.findByText(/\$25k limit used — 2024/)
    expectInDocumentOrder(tile, screen.getByRole('heading', { name: /Lots/ }))

    // The modeler payload's own figures — used and remaining. Scoped to the strip's own tile: the
    // gauge in the card below says "$6,082.87 left" too, and the whole point is that the two never
    // disagree; the tile's delta rounds the same figure to whole dollars (2026-09-25 polish §4.3).
    const strip = within(tile.closest('.stat-tile') as HTMLElement)
    expect(strip.getByText('$18,917.13')).toBeTruthy()
    expect(strip.getByText('$6,083 left')).toBeTruthy()

    // …and the four position tiles stand beside it, from the lots feed's totals block.
    const row = tile.closest('.kpi-row') as HTMLElement
    expect(row.querySelectorAll('.stat-tile').length).toBe(5)
    expect(within(row).getByText('Market value').closest('.stat-tile')?.textContent).toContain('$85,826.31')
    expect(within(row).getByText('Unrealized gain').closest('.stat-tile')?.textContent).toContain('+315.5%')
  })

  it('renders the chain, the provenance line and the $25k gauge', async () => {
    renderPage('/espp?section=purchase')
    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledWith({}))

    // Blank knobs resolved to the offerings + the latest quote, and the line says so.
    expect(
      await screen.findByText(
        'subscription from your offerings · FMV from the latest quote (as of Aug 15, 2026)',
      ),
    ).toBeTruthy()

    // Per-period chain (server values), and the derived row's own badge.
    expect(screen.getByText('$8,370.22')).toBeTruthy()
    expect(screen.getByText('$9,847.00')).toBeTruthy()
    // Scoped to its own row since 2026-09-07: the card's Refunded tile prints the same string.
    expect(within(rowFor('Mar–Aug 2024')).getByText('$681.28')).toBeTruthy()
    expect(screen.getByText('$9,070.13')).toBeTruthy()
    expect(screen.getByText('derived')).toBeTruthy()
    // Only the second period breaches the limit.
    expect(screen.getAllByText('Over limit')).toHaveLength(1)

    // The chain meter replaces the gauge (2026-09-07 spec §7): the limit row keeps the
    // gauge's aria contract, and the card's two-tile row becomes four tiles.
    const [limit, cash] = within(modelerCard()).getAllByRole('meter')
    expect(limit.getAttribute('aria-valuenow')).toBe('18917.13')
    expect(limit.getAttribute('aria-valuemin')).toBe('0')
    expect(limit.getAttribute('aria-valuemax')).toBe('25000')
    expect(cash.getAttribute('aria-valuenow')).toBe('16812')
    expect(screen.getByText('$18,917.13 used · $6,082.87 left')).toBeTruthy()
    expect(document.querySelector('.gauge')).toBeNull()
    // Scoped to the card's TILE row: "Refunded" also names a chip in the meter's legend.
    const card = within(modelerCard().querySelector('.kpi-row') as HTMLElement)
    expect(card.getByText('Out of pocket').closest('.stat-tile')?.textContent).toContain('$16,130.72')
    expect(card.getByText('Shares bought').closest('.stat-tile')?.textContent).toContain('390')
    expect(card.getByText('FMV of shares').closest('.stat-tile')?.textContent).toContain('$19,200.00')
    expect(card.getByText('Refunded').closest('.stat-tile')?.textContent).toContain('$681.28')
  })

  it('names the discount the modeler priced with, never a hardcoded 15%', async () => {
    renderPage('/espp?section=purchase')
    // The meter, not the heading: it only paints once the modeler payload has landed, which
    // is what puts the SERVER's discount in the sentence.
    await screen.findAllByRole('meter')
    fireEvent.click(screen.getByRole('button', { name: /^About What each period/ }))
    const text = screen.getByRole('tooltip').textContent ?? ''
    expect(text).toContain('a 10% discount on the lower of it and the FMV')
    expect(text).not.toContain('15%')
  })

  it('does not seed the knob boxes from the modeler echo', async () => {
    vi.mocked(fetchModeler).mockResolvedValue(
      // Even with an echo to seed FROM, the boxes stay empty: blank IS the smart default,
      // and a seeded box would pin next year's run to this year's prices (spec §6.2).
      modelerResponse({ subscription_price: '48.50900', carry_forward: '125.00' }),
    )
    renderPage('/espp?section=purchase')
    await screen.findAllByRole('meter')
    const card = modelerCard()

    expect((within(card).getByLabelText('Subscription price') as HTMLInputElement).value).toBe('')
    expect((within(card).getByLabelText('Purchase FMV') as HTMLInputElement).value).toBe('')
    expect((within(card).getByLabelText('Carry-forward') as HTMLInputElement).value).toBe('')
  })

  it('shows per-row subscription provenance', async () => {
    renderPage('/espp?section=purchase')
    await screen.findAllByRole('meter')
    const row = rowFor('1H24')

    // The 5dp price the row was chained at, verbatim, and which offering set it.
    expect(within(row).getByText('48.50900')).toBeTruthy()
    expect(within(row).getByText('Sep 1, 2023 offering')).toBeTruthy()
    expect(within(row).getByText('Sep 1, 2023 – Feb 29, 2024')).toBeTruthy()
  })

  it('saves a dirty stored row through updatePeriod and re-runs the model', async () => {
    renderPage('/espp?section=purchase')
    const base = await screen.findByLabelText('1H24 semi-annual base')
    fireEvent.change(base, { target: { value: '65000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save period changes & recalculate' }))
    await waitFor(() =>
      expect(updatePeriod).toHaveBeenCalledWith(1, {
        label: '1H24',
        period_start: '2023-09-01',
        period_end: '2024-02-29',
        semi_annual_base: '65000',
        additional_payments: '0.00',
        contribution_pct: '0.14', // "14" at human scale, shifted back to the stored fraction
      }),
    )
    // Save success re-runs the model; blank knobs stay omitted from the params.
    await waitFor(() => expect(vi.mocked(fetchModeler).mock.calls.length).toBeGreaterThan(1))
    expect(vi.mocked(createPeriod)).not.toHaveBeenCalled()
  })

  it('materializes a derived row through createPeriod with its derived label and dates', async () => {
    renderPage('/espp?section=purchase')
    const pct = await screen.findByLabelText('Mar–Aug 2024 contribution percent')
    fireEvent.change(pct, { target: { value: '15' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save period changes & recalculate' }))
    await waitFor(() =>
      expect(createPeriod).toHaveBeenCalledWith({
        label: 'Mar–Aug 2024',
        period_start: '2024-03-01',
        period_end: '2024-08-30',
        semi_annual_base: '60000.00',
        additional_payments: '0.00',
        contribution_pct: '0.15',
      }),
    )
    // Only the touched row is written — the stored one was never dirty.
    expect(vi.mocked(updatePeriod)).not.toHaveBeenCalled()
  })

  it('says the chain is stale while a cell is dirty, and stops once it is saved', async () => {
    renderPage('/espp?section=purchase')
    const base = await screen.findByLabelText('1H24 semi-annual base')
    // Nothing is dirty on arrival, so nothing claims to be stale.
    expect(screen.queryByText(/has unsaved edits/)).toBeNull()

    fireEvent.change(base, { target: { value: '65000' } })
    expect(
      screen.getByText(
        '1H24 has unsaved edits. Saving updates just this period.',
      ),
    ).toBeTruthy()
    // The page-top tile carries its own stale cue (2026-08-31 review round): the headline
    // must never keep asserting a figure the card below is disclaiming.
    expect(
      screen.getByText(
        'Unsaved period edits below — this figure is stale until you save & recalculate.',
      ),
    ).toBeTruthy()
    // The chain columns are NOT recomputed behind the note — they stay the server's.
    expect(screen.getByText('$8,370.22')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Save period changes & recalculate' }))
    await waitFor(() => expect(vi.mocked(updatePeriod)).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByText(/unsaved edits/)).toBeNull())
    // The strip's cue leaves with the card's — both read the same derived dirty list. Its
    // own waitFor: the flag crosses ModelerCard's onDirtyChange effect, one commit later.
    await waitFor(() => expect(screen.queryByText(/Unsaved period edits below/)).toBeNull())
  })

  it('leaves an untouched table alone and just re-runs the chain', async () => {
    renderPage('/espp?section=purchase')
    await screen.findAllByRole('meter')

    fireEvent.click(screen.getByRole('button', { name: 'Recalculate preview' }))
    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2))
    expect(vi.mocked(updatePeriod)).not.toHaveBeenCalled()
    expect(vi.mocked(createPeriod)).not.toHaveBeenCalled()
  })

  it('recalculates with the typed knobs, omitting the blank ones', async () => {
    renderPage('/espp?section=purchase')
    await screen.findAllByRole('meter')

    fireEvent.change(within(modelerCard()).getByLabelText('Carry-forward'), {
      target: { value: '25' },
    })
    expect(screen.getByText(/Recalculate the preview to update the limit used/)).toBeTruthy()
    expect(screen.queryByText(/Unsaved period edits below/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Recalculate preview' }))

    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2))
    expect(screen.queryByText(/^Saved$/)).toBeNull()
    expect(createPeriod).not.toHaveBeenCalled()
    expect(updatePeriod).not.toHaveBeenCalled()
    // The blanks travel as '' and the client drops them (src/api/espp.ts) — that IS the
    // offerings-drive-the-price path.
    expect(vi.mocked(fetchModeler).mock.calls[1][0]).toEqual({
      subscriptionPrice: '',
      purchaseFmv: '',
      carryForward: '25',
    })
    // The lots table is a sibling component: a modeler refetch never touches it.
    expect(vi.mocked(fetchLots)).toHaveBeenCalledTimes(1)
  })

  it('year chips call the modeler with the picked year', async () => {
    renderPage('/espp?section=purchase')
    await screen.findAllByRole('meter')

    fireEvent.click(screen.getByRole('button', { name: '2025' }))
    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2))
    expect(vi.mocked(fetchModeler).mock.calls[1][0]).toEqual({
      subscriptionPrice: '',
      purchaseFmv: '',
      carryForward: '',
      year: 2025,
    })
  })

  it('reset deletes a stored row instantly and re-runs', async () => {
    renderPage('/espp?section=purchase')
    await screen.findAllByRole('meter')

    expect(confirmSpy).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Reset 1H24 to derived values' }))
    await waitFor(() => expect(vi.mocked(deletePeriod)).toHaveBeenCalledWith(1))
    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2))
    // A derived row has nothing stored to delete, so it is offered no Reset at all.
    expect(
      screen.queryByRole('button', { name: 'Reset Mar–Aug 2024 to derived values' }),
    ).toBeNull()
  })

  it("holds the contribution to the plan's 1–25%, in the box's own vocabulary", async () => {
    vi.mocked(fetchModeler).mockResolvedValue(ACME_MODELER_2032)
    renderPage('/espp?section=purchase')
    const pct = await screen.findByLabelText('Sep 2031–Feb 2032 contribution percent')
    const range = 'Sep 2031–Feb 2032: ESPP contributions are 1–25% of eligible pay — or 0 to not participate'

    // 30 is past the plan's top; 0.5 is half a percent on this box's scale, under its floor.
    for (const typed of ['30', '0.5']) {
      fireEvent.change(pct, { target: { value: typed } })
      const save = screen.getByRole('button', { name: 'Save period changes & recalculate' })
      save.focus()
      fireEvent.click(save)
      expect(await screen.findByText(range)).toBeTruthy()
      await waitFor(() => expect(document.activeElement).toBe(pct))
    }
    expect(vi.mocked(updatePeriod)).not.toHaveBeenCalled()

    // The plan's top is a legal election.
    fireEvent.change(pct, { target: { value: '25' } })
    expect(screen.queryByText(range)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save period changes & recalculate' }))
    await waitFor(() => expect(vi.mocked(updatePeriod)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updatePeriod)).toHaveBeenCalledWith(53, expect.objectContaining({ contribution_pct: '0.25' }))
  })

  it('lets a stored period outside the range go back whole with its own rate unchanged', async () => {
    // An import left the stored Sep–Feb period at 30% (invented). Like the server, only a rate
    // that CHANGES meets the plan's range: a new base saves, the stored rate riding along.
    vi.mocked(fetchModeler).mockResolvedValue({
      ...ACME_MODELER_2032,
      periods: [{ ...ACME_ROW_FEB_2032, contribution_pct: '0.300000000' }, ACME_ROW_AUG_2032],
    })
    renderPage('/espp?section=purchase')
    const range = 'Sep 2031–Feb 2032: ESPP contributions are 1–25% of eligible pay — or 0 to not participate'
    const base = await screen.findByLabelText('Sep 2031–Feb 2032 semi-annual base')
    fireEvent.change(base, { target: { value: '61000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save period changes & recalculate' }))
    await waitFor(() => expect(vi.mocked(updatePeriod)).toHaveBeenCalledTimes(1))
    const [id, body] = vi.mocked(updatePeriod).mock.calls[0]
    expect(id).toBe(53)
    expect(Number(body.contribution_pct)).toBe(0.3)
    expect(screen.queryByText(range)).toBeNull()
  })

  it.each(['semi-annual base', 'additional payments', 'contribution percent'])('focuses the invalid period cell: %s', async (fieldName) => {
    renderPage('/espp?section=purchase')
    const input = await screen.findByLabelText(`1H24 ${fieldName}`)
    fireEvent.change(input, { target: { value: 'invalid' } })
    const save = screen.getByRole('button', { name: 'Save period changes & recalculate' })
    save.focus()
    fireEvent.click(save)
    await screen.findByText('1H24: base, additional and contribution % must be numbers')
    await waitFor(() => expect(document.activeElement).toBe(input))
    expect(updatePeriod).not.toHaveBeenCalled()
    expect(createPeriod).not.toHaveBeenCalled()
  })

  it('renders a period save 409 verbatim, and keeps the edit', async () => {
    vi.mocked(updatePeriod).mockRejectedValue(
      new ApiError("espp period '1H24' already exists", 409),
    )
    renderPage('/espp?section=purchase')
    const base = await screen.findByLabelText('1H24 semi-annual base')
    fireEvent.change(base, { target: { value: '65000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save period changes & recalculate' }))

    expect(await screen.findByText("espp period '1H24' already exists")).toBeTruthy()
    // The typed cell stands — the edits are NOT cleared on a failure, so the retry writes
    // what the user is still looking at, and the row still reads as dirty.
    expect((screen.getByLabelText('1H24 semi-annual base') as HTMLInputElement).value).toBe(
      '$65,000.00',
    )
    expect(screen.getByText(/1H24 has unsaved edits/)).toBeTruthy()
    // ONE reconcile refetch, and no more: a failure re-reads the server rather than trusting
    // the table, because a sibling write in the same batch may have landed (see the partial
    // save test below). The chain that comes back is the server's, not the typed one.
    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2))
    expect(screen.getByText('$8,370.22')).toBeTruthy()
  })

  it('refetches to reconcile the ids when only PART of a multi-row save lands', async () => {
    // The stored row's PATCH fails; the derived row's POST (the default mock) succeeds.
    vi.mocked(updatePeriod).mockRejectedValueOnce(
      new ApiError('espp period 1H24 could not be saved', 500),
    )
    renderPage('/espp?section=purchase')
    const storedBase = await screen.findByLabelText('1H24 semi-annual base')
    fireEvent.change(storedBase, { target: { value: '65000' } })
    fireEvent.change(screen.getByLabelText('Mar–Aug 2024 semi-annual base'), {
      target: { value: '61000' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save period changes & recalculate' }))

    // The failure is the server's own sentence, verbatim...
    expect(await screen.findByText('the server had a problem (HTTP 500)')).toBeTruthy()
    await waitFor(() => expect(vi.mocked(createPeriod)).toHaveBeenCalledTimes(1))
    // ...but Promise.all only rejects on the FIRST failure: that POST still materialized a
    // period, and the row on screen still says `id: null`. Without this refetch the next
    // save POSTs the same label again and 409s forever.
    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2))
    // The failed row keeps its typed text for the retry (keyed by the id it already has).
    expect((screen.getByLabelText('1H24 semi-annual base') as HTMLInputElement).value).toBe(
      '$65,000.00',
    )
  })

  it('names an overridden subscription price in the provenance, year and row', async () => {
    renderPage('/espp?section=purchase')
    await screen.findAllByRole('meter')
    // The NEXT run is the overridden one: a knob price wins for every period, so the server
    // answers with no covering offering on any row.
    vi.mocked(fetchModeler).mockResolvedValueOnce(
      modelerResponse({
        subscription_source: 'override',
        subscription_price: '55',
        periods: [
          { ...storedRow, subscription_price: '55.00000', offering_start: null },
          { ...derivedRow, subscription_price: '55.00000', offering_start: null },
        ],
      }),
    )

    fireEvent.change(within(modelerCard()).getByLabelText('Subscription price'), {
      target: { value: '55' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Recalculate preview' }))

    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2))
    expect(vi.mocked(fetchModeler).mock.calls[1][0]).toEqual({
      subscriptionPrice: '55',
      purchaseFmv: '',
      carryForward: '',
    })
    // The year's line names the override; the FMV half still resolved to the quote.
    expect(
      await screen.findByText(
        'custom subscription price · FMV from the latest quote (as of Aug 15, 2026)',
      ),
    ).toBeTruthy()
    // And per row: offering_start is null, so the sub-line has to say WHICH null this is —
    // the knob, not the "latest quote" fallback a row without an offering otherwise gets.
    expect(within(rowFor('1H24')).getByText('override')).toBeTruthy()
    expect(within(rowFor('1H24')).getByText('55.00000')).toBeTruthy()
  })

  it('renders server warnings in the advisory register, not as an error', async () => {
    vi.mocked(fetchModeler).mockResolvedValue(
      modelerResponse({
        subscription_source: 'mixed',
        warnings: ['no offering covers Mar–Aug 2024; used the latest NVDA quote'],
      }),
    )
    renderPage('/espp?section=purchase')

    const warning = await screen.findByText(
      'no offering covers Mar–Aug 2024; used the latest NVDA quote',
    )
    expect(warning.className).toContain('espp-warning')
    // Advisory, not a failure: no banner, and the chain is on screen.
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getAllByRole('meter')[0]).toBeTruthy()
    expect(
      screen.getByText(
        'subscription mixed — offerings where they cover, latest quote elsewhere · FMV from the latest quote (as of Aug 15, 2026)',
      ),
    ).toBeTruthy()
  })

  it('lets only the NEWEST of two overlapping runs land', async () => {
    const slow = deferred<EsppModelerOut>()
    const fast = deferred<EsppModelerOut>()
    vi.mocked(fetchModeler)
      .mockResolvedValueOnce(modelerResponse()) // the mount
      .mockReturnValueOnce(slow.promise) // the 2025 chip
      .mockReturnValueOnce(fast.promise) // the 2024 chip
    renderPage('/espp?section=purchase')
    await screen.findByText(/\$18,917\.13 used/)

    // The primary is disabled while a run is in flight; the year chips are not, so they
    // are what puts two runs on the wire at once.
    fireEvent.click(screen.getByRole('button', { name: '2025' }))
    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('button', { name: '2024' }))
    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(3))

    fast.resolve(totalsUsing('22222.22'))
    expect(await screen.findByText(/\$22,222\.22 used/)).toBeTruthy()

    await act(async () => {
      slow.resolve(totalsUsing('11111.11'))
    })
    // The older run answers LAST and must not roll the gauge back to the year it was asked
    // about — the seq ref, not the network, decides which chain is on screen.
    expect(screen.queryByText(/\$11,111\.11 used/)).toBeNull()
    expect(screen.getByText(/\$22,222\.22 used/)).toBeTruthy()
  })

  it('drops a model failure that a newer run has already outlived', async () => {
    const stale = deferred<EsppModelerOut>()
    vi.mocked(fetchModeler)
      .mockResolvedValueOnce(modelerResponse()) // the mount
      .mockReturnValueOnce(stale.promise) // the 2025 chip
      .mockResolvedValueOnce(totalsUsing('22222.22')) // the 2024 chip
    renderPage('/espp?section=purchase')
    await screen.findByText(/\$18,917\.13 used/)

    fireEvent.click(screen.getByRole('button', { name: '2025' }))
    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('button', { name: '2024' }))
    expect(await screen.findByText(/\$22,222\.22 used/)).toBeTruthy()

    await act(async () => {
      stale.reject(new ApiError('model unavailable', 500))
    })
    // A failure only drops the chain it was asked about. This one is a run behind, so the
    // fresh chain stays and no banner appears for a question nobody is still asking.
    expect(screen.queryByText('model unavailable')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getAllByRole('meter')[0]).toBeTruthy()
    expect(screen.getByText(/\$22,222\.22 used/)).toBeTruthy()
  })

  it('keeps the lots table (and the knobs) when the modeler 422s', async () => {
    vi.mocked(fetchModeler).mockRejectedValue(
      new ApiError('no live price for NVDA; pass subscription_price and purchase_fmv', 422),
    )
    renderPage('/espp?section=purchase')

    // The 422's own sentence rides through the house grammar untouched: it names the two
    // knobs to fill in, which no paraphrase could (motion spec §9).
    expect(
      await screen.findByText(
        "Couldn't load the model — no live price for NVDA; pass subscription_price and purchase_fmv",
      ),
    ).toBeTruthy()

    // The knobs stay on screen: typing prices into them IS the way out of this 422.
    expect(screen.getByRole('button', { name: 'Recalculate preview' })).toBeTruthy()
    expect(screen.queryAllByRole('meter')).toHaveLength(0)
    fireEvent.click(screen.getByRole('tab', { name: 'Lots' }))
    expect(screen.getByText('$10,720.49')).toBeTruthy()
  })

  it('draws one meter row and em-dash tiles for a modeler payload from before the totals landed', async () => {
    // A warm snapshot (or an older backend) carries no total_shares / total_contribution /
    // total_refund: the contributions row and its two tiles have nothing to draw, and neither
    // may invent a zero.
    vi.mocked(fetchModeler).mockResolvedValue(
      modelerResponse({
        totals: {
          total_25k_value: '18917.13',
          out_of_pocket_cost: '16130.72',
          fmv_of_shares: '19200.00',
          remaining_25k: '6082.87',
        },
      }),
    )
    renderPage('/espp?section=purchase')
    await screen.findByText(/\$18,917\.13 used/)

    expect(within(modelerCard()).getAllByRole('meter')).toHaveLength(1)
    const card = within(modelerCard().querySelector('.kpi-row') as HTMLElement)
    expect(card.getByText('Shares bought').closest('.stat-tile')?.querySelector('.stat-value')?.textContent).toBe('—')
    expect(card.getByText('Refunded').closest('.stat-tile')?.querySelector('.stat-value')?.textContent).toBe('—')
    // The limit row still carries the full chain.
    expect(card.getByText('Out of pocket').closest('.stat-tile')?.textContent).toContain('$16,130.72')
  })

  it('does not remount the lots panel when the modeler reloads', async () => {
    renderPage('/espp?section=purchase')
    await screen.findAllByRole('meter')

    fireEvent.click(screen.getByRole('tab', { name: 'Lots' }))
    type('Notes', 'half-typed lot')
    fireEvent.click(screen.getByRole('tab', { name: 'Purchase model' }))
    fireEvent.click(screen.getByRole('button', { name: 'Recalculate preview' }))
    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2))

    fireEvent.click(screen.getByRole('tab', { name: 'Lots' }))
    expect(field('Notes').value).toBe('half-typed lot')
  })

  it('arms the period scroller on a COLD arrival, once the payload renders the table', async () => {
    // The bug the `active` argument exists for (2026-09-13 review round): ModelerCard mounts with
    // `data` null while the fetch is in flight, so its scroller is not in the DOM when the effect
    // first runs — without `active` the hook returned on the null ref and never ran again, and
    // the widest table on the page went unmasked for its whole life on every cold visit.
    const gate = deferred<EsppModelerOut>()
    vi.mocked(fetchModeler).mockReturnValue(gate.promise)
    renderPage('/espp?section=purchase')
    await screen.findByRole('heading', { name: /Purchase model/ })
    expect(document.querySelector('.espp-scroll .data-table')).toBeNull()

    await act(async () => {
      gate.resolve(modelerResponse())
    })
    const scroller = (await screen.findByRole('columnheader', { name: 'Period' })).closest(
      '.espp-scroll',
    ) as HTMLElement
    // jsdom lays nothing out, so the overflowing box is faked and announced through a scroll
    // event — which only lands if the hook attached its listener after the table arrived.
    Object.defineProperty(scroller, 'scrollWidth', { value: 900, configurable: true })
    Object.defineProperty(scroller, 'clientWidth', { value: 400, configurable: true })
    scroller.dispatchEvent(new Event('scroll'))
    expect(scroller.getAttribute('data-scroll-more')).toBe('right')
  })

  it('pins the period column and the row actions of the modeler scroller (spec §7)', async () => {
    renderPage('/espp?section=purchase')
    await screen.findByRole('heading', { name: /Purchase model — 2024/ })
    const table = modelerCard().querySelector('.espp-scroll .data-table') as HTMLTableElement
    expect(table.querySelector('thead th.col-identity')?.textContent).toBe('Period')
    expect(table.querySelector('tbody td.col-identity')).toBeTruthy()
    expect(table.querySelector('tbody td.row-actions')).toBeTruthy()
  })
})

describe('EsppPage — snapshot cache (2026-08-27 spec §1)', () => {
  it('paints the lots table instantly from a seeded snapshot and still revalidates', () => {
    setSnapshot('espp:lots', lotsResponse())
    // Never-resolving fetch: whatever is on screen came from the seed alone.
    vi.mocked(fetchLots).mockReturnValue(new Promise(() => {}))
    renderPage('/espp?section=lots')
    expect(screen.getByText('NVDA · $171.31 · as of Aug 15, 2026')).toBeTruthy()
    expect(screen.getByText('$10,720.49')).toBeTruthy()
    expect(vi.mocked(fetchLots)).toHaveBeenCalledTimes(1)
  })

  it('seeds offerings and the DEFAULT modeler run from their own keys', () => {
    setSnapshot('espp:offerings', [septOffering])
    setSnapshot('espp:modeler:default', modelerResponse())
    vi.mocked(fetchOfferings).mockReturnValue(new Promise(() => {}))
    vi.mocked(fetchModeler).mockReturnValue(new Promise(() => {}))
    renderPage('/espp?section=lots')
    // The offering row and the modeler's chain are both up before either request answers.
    expect(screen.getByText('Sep 1, 2023')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Purchase model' }))
    expect(screen.getByText(/\$18,917\.13 used/)).toBeTruthy()
    // The mount run asks for the default (no params) and caches under the default key.
    expect(vi.mocked(fetchModeler)).toHaveBeenCalledWith({})
  })

  it('arms the employer bars on a resolution even when the payload is unchanged', async () => {
    setSnapshot('espp:lots', lotsResponse())
    renderPage('/espp?section=lots')
    // The bars trigger sits BEFORE the equality skip, so the ticker's history is still
    // fetched on a byte-identical revalidation.
    await waitFor(() => expect(fetchPriceHistory).toHaveBeenCalledWith('NVDA', 3650))
  })

  it('a changed revalidation payload updates the lots table', async () => {
    setSnapshot('espp:lots', lotsResponse())
    vi.mocked(fetchLots).mockResolvedValue(lotsResponse({ current_price: '200.0000' }))
    renderPage('/espp?section=lots')
    expect(screen.getByText('NVDA · $171.31 · as of Aug 15, 2026')).toBeTruthy()
    expect(await screen.findByText('NVDA · $200.00 · as of Aug 15, 2026')).toBeTruthy()
  })

  it('never caches a parameterized modeler run under the default key', async () => {
    renderPage('/espp?section=purchase')
    await screen.findByText(/\$18,917\.13 used/)
    const cachedDefault = getSnapshot<EsppModelerOut>('espp:modeler:default')
    expect(cachedDefault).toEqual(modelerResponse())
    // A year chip is a parameterized run: it lands on screen but never in the cache.
    vi.mocked(fetchModeler).mockResolvedValue(totalsUsing('22222.22'))
    fireEvent.click(screen.getByRole('button', { name: '2025' }))
    expect(await screen.findByText(/\$22,222\.22 used/)).toBeTruthy()
    expect(getSnapshot<EsppModelerOut>('espp:modeler:default')).toEqual(cachedDefault)
  })
})

describe('EsppPage — the lot form follows rule H (2026-12-06 spec §2)', () => {
  it('lets a NEW lot leave the qualifying date blank — the POST omits it for the server to derive', async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    vi.mocked(fetchOfferings).mockResolvedValue([ACME_OFFERING])
    renderPage('/espp?section=lots')
    await screen.findByText('through Sep 3, 2032')

    openLot()
    type('Purchase date', '2031-08-29')
    // Never prefilled: blank is "the server derives it", and nobody had to clear a guess.
    expect(field('Qualifying date').value).toBe('')
    type('Shares', '40')
    type('FMV', '95.60')
    fireEvent.click(screen.getByRole('button', { name: 'Add lot' }))

    await waitFor(() => expect(vi.mocked(createLot)).toHaveBeenCalledTimes(1))
    const body = vi.mocked(createLot).mock.calls[0][0]
    expect('qualifying_date' in body).toBe(false)
    expect(body).toEqual({
      purchase_date: '2031-08-29',
      shares: '40',
      subscription_price: '104.50000',
      purchase_fmv: '95.60',
      notes: null,
    })
  })

  it('names only the boxes a new lot really needs when it is incomplete', async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    renderPage('/espp?section=lots')
    await screen.findByRole('button', { name: '+ Add Lot' })
    openLot()
    // One box typed: a CLEAN form's Add lot is quiet ("No changes to save") and submits nothing.
    type('Shares', '40')
    fireEvent.click(screen.getByRole('button', { name: 'Add lot' }))
    expect(await screen.findByText('Purchase date, shares, subscription and FMV are required')).toBeTruthy()
    expect(vi.mocked(createLot)).not.toHaveBeenCalled()
  })

  it('keeps the qualifying date required on an edit, and sends a date only when it changed', async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    renderPage('/espp?section=lots')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit lot from Aug 29, 2031' }))

    type('Qualifying date', '')
    fireEvent.click(screen.getByRole('button', { name: 'Save lot' }))
    expect(
      await screen.findByText('Purchase date, qualifying date, shares, subscription and FMV are required'),
    ).toBeTruthy()
    expect(vi.mocked(updateLot)).not.toHaveBeenCalled()

    type('Qualifying date', '2032-09-04')
    fireEvent.click(screen.getByRole('button', { name: 'Save lot' }))
    await waitFor(() => expect(vi.mocked(updateLot)).toHaveBeenCalledTimes(1))
    // The purchase date did not change, so it stays out of the body.
    expect(vi.mocked(updateLot).mock.calls[0]).toEqual([
      31,
      {
        qualifying_date: '2032-09-04',
        shares: '40.0000',
        subscription_price: '104.50000',
        purchase_fmv: '95.20000',
        purchase_price: '80.92000',
        sold_date: null,
        sold_price: null,
        notes: null,
      },
    ])
  })

  it('says what a blank qualifying date resolves to, under its box', async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    renderPage('/espp?section=lots')
    const note = await screen.findByText(/leave it blank and the server sets the first qualifying day/)
    expect(note.className).toBe('espp-field-note')
    expect(note.textContent).toContain(
      "the day after the later of 2 years from the offering's first trading day and 1 year from the purchase",
    )
    // The note sits outside the label, so the box keeps its own accessible name.
    expect(field('Qualifying date').id).toBe('lot-qualifying-date')
  })

  it("leaves rule H to the server: a typed early date is sent, and the 422's sentence shows verbatim", async () => {
    // The server's refusal of a date before the first qualifying day (wording as the API builds it).
    const refusal =
      "The first qualifying day is Sep 4, 2032: more than 2 years after the offering's first trading day and more than 1 year after the purchase"
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    vi.mocked(fetchOfferings).mockResolvedValue([ACME_OFFERING])
    vi.mocked(createLot).mockRejectedValue(new ApiError(refusal, 422))
    renderPage('/espp?section=lots')
    await screen.findByText('through Sep 3, 2032')

    openLot()
    type('Purchase date', '2031-08-29')
    type('Qualifying date', '2032-09-03') // the bare anniversary: one day early
    type('Shares', '40')
    type('FMV', '95.60')
    fireEvent.click(screen.getByRole('button', { name: 'Add lot' }))

    await waitFor(() => expect(vi.mocked(createLot)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createLot).mock.calls[0][0].qualifying_date).toBe('2032-09-03')
    expect(await screen.findByText(refusal)).toBeTruthy()
    // The typed row survives the refusal, so the fix is one box away.
    expect(field('Qualifying date').value).toBe('2032-09-03')
  })
})

// The fix chips toast an Undo, so these mounts carry the real toast host.
const renderWithToasts = (entry: string) =>
  render(<ToastProvider><MemoryRouter initialEntries={[entry]}><EsppPage /></MemoryRouter></ToastProvider>)

describe('EsppPage — lot checks with one-click fixes (2026-12-06 spec §2, §4)', () => {
  it("lists each flagged lot in the server's words, with only the fixes that change something", async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    renderPage('/espp?section=lots')
    const checks = await screen.findByRole('list', { name: 'Lot checks' })
    const items = within(checks).getAllByRole('listitem')
    expect(items).toHaveLength(1) // the Feb lot is clean
    expect(items[0].textContent).toContain(
      'Aug 29, 2031 lot: Qualifies on Sep 4, 2032, not Sep 3, 2032 — the rule is more than 1 and 2 years · Purchase FMV is the close on the purchase date: $95.60',
    )
    expect(
      within(items[0]).getByRole('button', {
        name: 'Use Sep 4, 2032 as the qualifying date of the Aug 29, 2031 lot',
      }).textContent,
    ).toBe('Use Sep 4, 2032')
    expect(
      within(items[0]).getByRole('button', { name: 'Use close 95.60000 as the FMV of the Aug 29, 2031 lot' })
        .textContent,
    ).toBe('Use close')
  })

  it('moves the qualifying date with a logged PATCH, re-runs the model, and undoes that batch', async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    vi.mocked(updateLotLogged).mockResolvedValue({
      data: { ...ACME_AUG_LOT, qualifying_date: '2032-09-04' },
      batchId: 'lot-fix',
    })
    renderWithToasts('/espp?section=lots')
    fireEvent.click(
      await screen.findByRole('button', { name: 'Use Sep 4, 2032 as the qualifying date of the Aug 29, 2031 lot' }),
    )

    await waitFor(() =>
      expect(vi.mocked(updateLotLogged)).toHaveBeenCalledWith(31, { qualifying_date: '2032-09-04' }),
    )
    expect(await screen.findByText("Set the Aug 29, 2031 lot's qualifying date to Sep 4, 2032")).toBeTruthy()
    // A recorded purchase is a model row (spec §6): the lots AND the model reload before the toast.
    expect(vi.mocked(fetchLots)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText("Restored the Aug 29, 2031 lot's qualifying date")).toBeTruthy()
    expect(undoBatch).toHaveBeenCalledWith('lot-fix')
    expect(vi.mocked(fetchLots)).toHaveBeenCalledTimes(3)
    expect(vi.mocked(updateLot)).not.toHaveBeenCalled()
  })

  it('takes the purchase-day close as the FMV and sends nothing else', async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    vi.mocked(updateLotLogged).mockResolvedValue({ data: ACME_AUG_LOT, batchId: 'lot-fix' })
    renderWithToasts('/espp?section=lots')
    fireEvent.click(
      await screen.findByRole('button', { name: 'Use close 95.60000 as the FMV of the Aug 29, 2031 lot' }),
    )
    await waitFor(() =>
      expect(vi.mocked(updateLotLogged)).toHaveBeenCalledWith(31, { purchase_fmv: '95.60000' }),
    )
    expect(await screen.findByText("Set the Aug 29, 2031 lot's FMV to 95.60000")).toBeTruthy()
  })

  it('lists nothing for a payload from before the checks', async () => {
    vi.mocked(fetchLots).mockResolvedValue({
      ...ACME_LOTS,
      lots: ACME_LOTS.lots.map((lot) => ({ ...lot, warnings: undefined })),
    })
    renderPage('/espp?section=lots')
    await screen.findByRole('button', { name: '+ Add Lot' })
    expect(screen.queryByRole('list', { name: 'Lot checks' })).toBeNull()
  })
})

describe('EsppPage — offerings key on the first trading day (2026-12-06 spec §3)', () => {
  it('says what an offering start is, in the card and in its hint', async () => {
    renderPage('/espp?section=lots')
    await screen.findByRole('heading', { name: /Subscription offerings/ })
    const card = offeringsCard()
    expect(card.textContent).toContain(
      "Offering start = the offering's first trading day (not the enrollment window). Each purchase is priced from the offering covering its purchase date.",
    )
    expect(card.textContent).not.toContain('on or before')
    fireEvent.click(within(card).getByRole('button', { name: /^About Each offering fixes your/ }))
    expect(screen.getByRole('tooltip').textContent).toContain('at the close of its first trading day')
  })

  it('offers the first close ON OR AFTER the typed start, up to 10 days on, and can move the start', async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    vi.mocked(fetchPriceHistory).mockResolvedValue({ ticker: 'ACME', points: ACME_BARS })
    renderPage('/espp?section=lots')
    await screen.findByRole('heading', { name: /Subscription offerings/ })
    await waitFor(() => expect(vi.mocked(fetchPriceHistory)).toHaveBeenCalledTimes(1))
    const card = offeringsCard()
    fireEvent.click(screen.getByRole('button', { name: '+ Add Offering' }))
    const start = within(card).getByLabelText('Offering start') as HTMLInputElement
    const price = within(card).getByLabelText('Subscription price') as HTMLInputElement

    // Labor Day: the grant date is the next session, Tuesday.
    fireEvent.change(start, { target: { value: '2030-09-02' } })
    expect((await within(card).findByText(/first trading day close/)).textContent).toContain(
      'first trading day close, Sep 3, 2030: 104.50',
    )
    expect(price.value).toBe('') // never auto-applied
    fireEvent.click(
      within(card).getByRole('button', {
        name: 'Use Sep 3, 2030 as the offering start and its close as the subscription price',
      }),
    )
    expect(start.value).toBe('2030-09-03')
    expect(price.value).toBe('104.50')
    // On the day itself, the chip only copies the price.
    expect(within(card).getByRole('button', { name: 'Use the Sep 3, 2030 close as the subscription price' })).toBeTruthy()

    // Nothing on or after within 10 days (the next bar is 20 days on; none after the 4th): no chip.
    for (const day of ['2030-08-10', '2030-09-20']) {
      fireEvent.change(start, { target: { value: day } })
      expect(within(card).queryByText(/first trading day close/)).toBeNull()
    }
  })

  it('lists an offering the server flags, and moves its start with one logged, undoable click', async () => {
    vi.mocked(fetchOfferings).mockResolvedValue([HOLIDAY_OFFERING])
    vi.mocked(updateOfferingLogged).mockResolvedValue({ data: ACME_OFFERING, batchId: 'offering-fix' })
    renderWithToasts('/espp?section=lots')
    const checks = await screen.findByRole('list', { name: 'Offering checks' })
    expect(checks.textContent).toContain(
      "Sep 2, 2030 offering: Sep 2, 2030 was not a trading day — the offering's grant date is its first trading day, Sep 3, 2030 · Subscription price is the close on the grant date: $104.50 on Sep 3, 2030",
    )
    fireEvent.click(
      within(checks).getByRole('button', { name: 'Use Sep 3, 2030 as the start of the Sep 2, 2030 offering' }),
    )
    await waitFor(() =>
      expect(vi.mocked(updateOfferingLogged)).toHaveBeenCalledWith(22, { offering_start: '2030-09-03' }),
    )
    expect(await screen.findByText('Moved the Sep 2, 2030 offering to Sep 3, 2030')).toBeTruthy()
    // The chain re-prices AND the lots re-check: a lot's first qualifying day hangs off its offering.
    expect(vi.mocked(fetchOfferings)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetchLots)).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText("Restored the Sep 2, 2030 offering's start")).toBeTruthy()
    expect(undoBatch).toHaveBeenCalledWith('offering-fix')
  })

  it('sets the subscription price to the grant-date close with the other chip', async () => {
    vi.mocked(fetchOfferings).mockResolvedValue([HOLIDAY_OFFERING])
    vi.mocked(updateOfferingLogged).mockResolvedValue({ data: ACME_OFFERING, batchId: 'offering-fix' })
    renderWithToasts('/espp?section=lots')
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Use 104.50000 as the subscription price of the Sep 2, 2030 offering',
      }),
    )
    await waitFor(() =>
      expect(vi.mocked(updateOfferingLogged)).toHaveBeenCalledWith(22, { subscription_price: '104.50000' }),
    )
    expect(await screen.findByText("Set the Sep 2, 2030 offering's subscription price to 104.50000")).toBeTruthy()
  })

  it('lists a warning without a chip when the suggestion only echoes the stored value', async () => {
    // The server sends a suggestion only when it differs; the chips keep their own belt anyway.
    vi.mocked(fetchOfferings).mockResolvedValue([
      { ...ACME_OFFERING, warnings: ['An advisory'], suggested_start: '2030-09-03', suggested_price: '104.50' },
    ])
    renderPage('/espp?section=lots')
    const checks = await screen.findByRole('list', { name: 'Offering checks' })
    expect(checks.textContent).toContain('Sep 3, 2030 offering: An advisory')
    expect(within(checks).queryByRole('button')).toBeNull()
  })

  it('points an empty book at offerings by their first trading day', async () => {
    vi.mocked(fetchOfferings).mockResolvedValue([])
    renderPage('/espp?section=lots')
    expect(
      await screen.findByText(/add each offering's first trading day and its close to drive the/),
    ).toBeTruthy()
  })
})

describe('EsppPage — the price reset watch (2026-12-06 spec §5)', () => {
  it('shows the watch on Summary and opens the offering form seeded from a suggestion', async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    renderPage('/espp')
    const banner = await screen.findByRole('region', { name: 'Price reset watch' })
    fireEvent.click(within(banner).getByRole('button', { name: 'Add reset offering starting Sep 2, 2031' }))

    // The Lots view, its offering form holding the suggestion — unsaved until the user adds it.
    await screen.findByRole('heading', { name: /Subscription offerings/ })
    const card = offeringsCard()
    expect((within(card).getByLabelText('Offering start') as HTMLInputElement).value).toBe('2031-09-02')
    expect((within(card).getByLabelText('Subscription price') as HTMLInputElement).value).toBe('95.10000')
    expect((within(card).getByLabelText('Offering notes') as HTMLInputElement).value).toBe(
      'Reset after the Aug 29, 2031 purchase',
    )
    await waitFor(() => expect(document.activeElement?.id).toBe('offering-start'))
    expect(vi.mocked(createOffering)).not.toHaveBeenCalled()
  })

  it('stays off Summary for a payload with nothing to watch', async () => {
    renderPage('/espp')
    // The strip's labels land with the lots payload, in the same commit the banner would.
    await screen.findAllByText('Market value')
    expect(screen.queryByRole('region', { name: 'Price reset watch' })).toBeNull()
  })

  it("warns on the Purchase model card in the server's own words, once", async () => {
    // The modeler line is the server's (it rides in `warnings`): the card composes no second one.
    vi.mocked(fetchModeler).mockResolvedValue(ACME_MODELER_2032)
    renderPage('/espp?section=purchase')
    const line = await screen.findByText(ACME_RESET_WARNING)
    expect(line.className).toBe('drill-hint espp-warning')
    expect(screen.getAllByText(/is below your \$104\.50 subscription price/)).toHaveLength(1)
  })
})

describe('EsppPage — the purchase model per purchase (2026-12-06 spec §6, §11)', () => {
  it('shows recorded purchases as they happened, with the gaps said out loud', async () => {
    vi.mocked(fetchModeler).mockResolvedValue(ACME_MODELER_2031)
    renderPage('/espp?section=purchase')
    await screen.findByLabelText('Sep 2030–Feb 2031 semi-annual base')
    const feb = rowFor('Sep 2030–Feb 2031')
    const aug = rowFor('Mar–Aug 2031')
    // Contribution, available, cost, refund and carry out are unknown for the February purchase.
    expect(within(feb).getAllByText('—')).toHaveLength(5)
    // ONE provenance badge: "recorded" wins over "derived" on the unstored February row.
    expect(within(feb).getByText('recorded')).toBeTruthy()
    expect(within(feb).queryByText('derived')).toBeNull()
    expect(within(aug).getByText('recorded')).toBeTruthy()
    // The FMV column: the row's own FMV, verbatim at 5dp, and where it came from.
    expect(feb.textContent).toContain('96.80000')
    expect(within(feb).getByText('recorded lot')).toBeTruthy()
    expect(aug.textContent).toContain('95.20000')
    // A recorded purchase's price is the lot's stored 5dp; the Price column prints it as money.
    expect(feb.textContent).toContain('$82.28')
    expect(feb.textContent).not.toContain('82.28000')
    // A row is labelled by its period. A stored period keeps its calendar end, even when the
    // purchase it took was days earlier — no field carries the purchase date itself.
    expect(within(feb).getByText('Sep 1, 2030 – Feb 28, 2031')).toBeTruthy()
    expect(within(aug).getByText('Mar 1, 2031 – Aug 31, 2031')).toBeTruthy()
    const card = modelerCard()
    expect(card.textContent).toContain(
      "— marks a recorded purchase whose contributions were never stored: its shares, price and 25k value come from the lot. Type the period's base and rate, then save, to fill in the rest.",
    )
    expect(card.textContent).toContain(
      'Out of pocket and Refunded count only the periods whose contributions are known.',
    )
    // A lot-only year: the payload's summaries say "mixed" and quoted_at is null — the line names
    // the rows' own source and dates nothing.
    expect(within(card).getByText('subscription from your offerings · FMV from recorded purchases')).toBeTruthy()
    expect(card.textContent).not.toMatch(/Invalid Date|as of null|as of —|NaN/)
  })

  it('names each FMV source in row order when the purchases mix them', async () => {
    vi.mocked(fetchModeler).mockResolvedValue({
      ...ACME_MODELER_2031,
      periods: [ACME_ROW_FEB_2031, { ...ACME_ROW_AUG_2031, purchase_fmv: '95.60000', fmv_source: 'close' }],
    })
    renderPage('/espp?section=purchase')
    expect(
      await screen.findByText(
        'subscription from your offerings · FMV from recorded purchases, then purchase-day closes',
      ),
    ).toBeTruthy()
    expect(within(rowFor('Mar–Aug 2031')).getByText('purchase-day close')).toBeTruthy()
  })

  it('says a recorded purchase no offering covers is priced from its lot, never "latest quote"', async () => {
    // The server may name such a row's source "offering" while sending no offering_start.
    vi.mocked(fetchModeler).mockResolvedValue({
      ...ACME_MODELER_2031,
      periods: [{ ...ACME_ROW_FEB_2031, offering_start: null }, ACME_ROW_AUG_2031],
    })
    renderPage('/espp?section=purchase')
    await screen.findByLabelText('Sep 2030–Feb 2031 semi-annual base')
    const subscription = within(rowFor('Sep 2030–Feb 2031')).getAllByRole('cell')[1]
    expect(subscription.textContent).toBe('104.50000recorded lot')
    expect(modelerCard().textContent).not.toMatch(/Invalid Date|NaN/)
  })

  it('dates the quote for purchases still ahead, and marks the slot-filler illustrative', async () => {
    vi.mocked(fetchModeler).mockResolvedValue(ACME_MODELER_2032)
    renderPage('/espp?section=purchase')
    expect(
      await screen.findByText('subscription from your offerings · FMV from the latest quote (as of Nov 14, 2031)'),
    ).toBeTruthy()
    expect(within(rowFor('Sep 2031–Feb 2032')).getByText('latest quote')).toBeTruthy()
    // The server marks EVERY derived row illustrative, a slot-filler beside a stored period too.
    expect(within(rowFor('Mar–Aug 2032')).getByText('illustrative')).toBeTruthy()
    expect(within(rowFor('Sep 2031–Feb 2032')).queryByText('illustrative')).toBeNull()
  })

  it('keeps "derived" for a slot-filler from before the batch', async () => {
    vi.mocked(fetchModeler).mockResolvedValue({
      ...ACME_MODELER_2032,
      periods: [ACME_MODELER_2032.periods[0], { ...ACME_ROW_AUG_2032, illustrative: undefined }],
    })
    renderPage('/espp?section=purchase')
    await screen.findByLabelText('Mar–Aug 2032 semi-annual base')
    expect(within(rowFor('Mar–Aug 2032')).getByText('derived')).toBeTruthy()
  })

  it('marks an empty year illustrative and says what it repeats', async () => {
    vi.mocked(fetchModeler).mockResolvedValue({
      ...ACME_MODELER_2032,
      periods: ACME_MODELER_2032.periods.map((row) => ({ ...row, id: null, stored: false, illustrative: true })),
    })
    renderPage('/espp?section=purchase')
    await screen.findByLabelText('Sep 2031–Feb 2032 semi-annual base')
    expect(within(rowFor('Sep 2031–Feb 2032')).getByText('illustrative')).toBeTruthy()
    expect(within(rowFor('Sep 2031–Feb 2032')).queryByText('derived')).toBeNull()
    expect(modelerCard().textContent).toContain(
      'Illustrative rows: nothing is stored or recorded for these purchases yet, so they repeat your latest stored period.',
    )
  })

  it('explains Additional, the per-purchase FMV, the carry default and the pricing rule', async () => {
    vi.mocked(fetchModeler).mockResolvedValue(ACME_MODELER_2032)
    renderPage('/espp?section=purchase')
    await screen.findByLabelText('Sep 2031–Feb 2032 semi-annual base')
    const card = modelerCard()
    fireEvent.click(within(card).getByRole('button', { name: /^About Eligible variable cash in/ }))
    expect(screen.getByRole('tooltip').textContent).toContain(
      'Eligible variable cash in this period — overtime, commissions, performance bonuses. Not a signing bonus or stock income.',
    )
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(within(card).getByLabelText('Carry-forward').getAttribute('placeholder')).toBe("last year's carry")
    // Unchanged on purpose: the knob moves only the purchases still ahead, and for those blank IS
    // the latest quote.
    expect(within(card).getByLabelText('Purchase FMV').getAttribute('placeholder')).toBe('latest quote')
    expect(card.textContent).toContain('a typed FMV only the purchases still ahead')
    fireEvent.click(within(card).getByRole('button', { name: /^About What each period buys/ }))
    expect(screen.getByRole('tooltip').textContent).toContain(
      'priced at the subscription price of the offering covering its purchase date and a 15% discount on the lower of it and the FMV',
    )
  })
})

describe('EsppPage — assume a price reset (2026-12-06 spec §5)', () => {
  it('re-runs the model with the reset assumed, shows the assumed offering, and drops it when unticked', async () => {
    // Both queued answers are consumed here — the mount, then the tick; the untick takes the default.
    vi.mocked(fetchModeler)
      .mockResolvedValueOnce(ACME_MODELER_2032)
      .mockResolvedValueOnce(ACME_MODELER_2032_RESET)
      .mockResolvedValue(ACME_MODELER_2032)
    renderPage('/espp?section=purchase')
    const toggle = (await screen.findByRole('checkbox', { name: 'Assume a price reset' })) as HTMLInputElement
    expect(toggle.checked).toBe(false)
    expect(modelerCard().textContent).toContain("Whether a reset happens is your plan's rule")

    fireEvent.click(toggle)
    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2))
    expect(vi.mocked(fetchModeler).mock.calls[1][0]).toEqual({
      subscriptionPrice: '',
      purchaseFmv: '',
      carryForward: '',
      assumeReset: true,
    })
    expect(await screen.findByText('assumed reset · Mar 1, 2032')).toBeTruthy()
    expect(
      screen.getByText(
        'subscription from your offerings, then an assumed reset · FMV from the latest quote (as of Nov 14, 2031)',
      ),
    ).toBeTruthy()
    expect(screen.getByText('$8,257.20 used · $16,742.80 left')).toBeTruthy()

    fireEvent.click(toggle)
    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(3))
    expect(vi.mocked(fetchModeler).mock.calls[2][0]).not.toHaveProperty('assumeReset')
    await waitFor(() => expect(screen.queryByText('assumed reset · Mar 1, 2032')).toBeNull())
  })

  it('keeps the assumption when a year chip re-runs the model', async () => {
    vi.mocked(fetchModeler).mockResolvedValue(ACME_MODELER_2032)
    renderPage('/espp?section=purchase')
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Assume a price reset' }))
    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('button', { name: '2031' }))
    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(3))
    expect(vi.mocked(fetchModeler).mock.calls[2][0]).toEqual({
      subscriptionPrice: '',
      purchaseFmv: '',
      carryForward: '',
      year: 2031,
      assumeReset: true,
    })
  })
})

describe('EsppPage — rate checks (2026-12-06 spec §7)', () => {
  it("offers the paycheck's rate for a period stored at another, as one logged, undoable PATCH", async () => {
    vi.mocked(fetchModeler).mockResolvedValue(ACME_MODELER_2032)
    vi.mocked(fetchPeriods).mockResolvedValue([ACME_RATE_PERIOD])
    vi.mocked(updatePeriodLogged).mockResolvedValue({
      data: { ...ACME_RATE_PERIOD, contribution_pct: '0.070000000', rate_warning: null },
      batchId: 'rate-fix',
    })
    renderWithToasts('/espp?section=purchase')
    const checks = await screen.findByRole('list', { name: 'Rate checks' })
    expect(checks.textContent).toContain(
      'Sep 2031–Feb 2032: This period is stored at 10% but your paycheck deducts 7%',
    )
    const chip = within(checks).getByRole('button', { name: 'Use 7% for Sep 2031–Feb 2032' })
    expect(chip.textContent).toBe('Use 7%')
    // The chip goes quiet while the model runs; the mount's run must land before the click counts.
    await screen.findByLabelText('Sep 2031–Feb 2032 semi-annual base')
    await waitFor(() => expect(chip.getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(chip)

    await waitFor(() =>
      expect(vi.mocked(updatePeriodLogged)).toHaveBeenCalledWith(53, { contribution_pct: '0.070000000' }),
    )
    expect(await screen.findByText('Set Sep 2031–Feb 2032 to 7%')).toBeTruthy()
    // The chain re-runs and the checks re-read, both before the toast.
    expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetchPeriods)).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText("Restored Sep 2031–Feb 2032's rate")).toBeTruthy()
    expect(undoBatch).toHaveBeenCalledWith('rate-fix')
    expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(3)
  })

  it('hides the checks, and nothing else, when the periods list fails', async () => {
    vi.mocked(fetchModeler).mockResolvedValue(ACME_MODELER_2032)
    vi.mocked(fetchPeriods).mockRejectedValue(new ApiError('the server had a problem', 503))
    renderPage('/espp?section=purchase')
    await screen.findByLabelText('Sep 2031–Feb 2032 semi-annual base')
    await waitFor(() => expect(vi.mocked(fetchPeriods)).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('list', { name: 'Rate checks' })).toBeNull()
    expect(screen.queryByText(/couldn.t load|could not load/i)).toBeNull()
  })
})

describe('EsppPage — purchase cost (2026-12-06 spec §11)', () => {
  it('heads the lots column Purchase cost, with the 1099-B note', async () => {
    renderPage('/espp?section=lots')
    const header = await screen.findByRole('columnheader', { name: /^Purchase cost/ })
    fireEvent.click(within(header).getByRole('button', { name: /^About What the 1099-B reports/ }))
    expect(screen.getByRole('tooltip').textContent).toBe(
      "What the 1099-B reports as basis. Your tax basis adds the sale's ordinary income — Form 8949 adjusts it; Form 3922 records the purchase.",
    )
    expect(screen.queryByRole('columnheader', { name: 'Cost basis' })).toBeNull()
  })
})

it('keeps pending edits when switching layouts and marks both affected periods', async () => {
  renderPage('/espp?section=purchase')
  await screen.findByRole('heading', { name: /Purchase model — 2024/ })
  const input = screen.getByLabelText('1H24 semi-annual base') as HTMLInputElement
  fireEvent.change(input, { target: { value: '55000' } })
  expect(screen.getAllByText('Awaiting recalculation')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: 'Full table' }))
  expect(screen.getByLabelText('1H24 semi-annual base')).toBe(input)
  expect(input.value).toBe('$55,000.00')
  expect(updatePeriod).not.toHaveBeenCalled()
})

it('opens both ledgers through the add slots and preserves a draft across another edit', async () => {
  renderPage('/espp?section=lots')
  const slot = await screen.findByRole('button', { name: '+ Add Lot' })
  expect(slot.getAttribute('aria-haspopup')).toBe('dialog')
  expect(screen.queryByRole('button', { name: 'Add lot' })).toBeNull()
  fireEvent.click(slot)
  type('Shares', '31')
  fireEvent.click(screen.getByRole('button', { name: 'Close the new lot form' }))
  expect(slot.textContent).toContain('draft kept')
  fireEvent.click(screen.getAllByRole('button', { name: /^Edit lot from/ })[0])
  fireEvent.click(screen.getByRole('button', { name: 'Cancel the lot edit' }))
  fireEvent.click(slot)
  expect(field('Shares').value).toBe('31')
  fireEvent.click(screen.getByRole('button', { name: /Discard draft/ }))
  expect(field('Shares').value).toBe('')
  fireEvent.click(screen.getByRole('button', { name: 'Close the new lot form' }))
  fireEvent.click(screen.getByRole('button', { name: '+ Add Offering' }))
  expect(screen.getByRole('button', { name: 'Add offering' })).toBeTruthy()
  expect(createLot).not.toHaveBeenCalled()
  expect(createOffering).not.toHaveBeenCalled()
})

// 2026-12-16 secondary tabs spec §5: the Lots tab says how many stored rows the checks flag —
// lots with warnings plus offerings with warnings.
describe('EsppPage — the Lots tab’s badge (2026-12-16 secondary tabs §5)', () => {
  it('counts flagged lots and offerings, heard as the tab’s description', async () => {
    vi.mocked(fetchLots).mockResolvedValue(lotsResponse({
      lots: [lot({ warnings: ['A test warning', 'Another test warning'] }), lot({ id: 4, warnings: ['A test warning'] }), lot({ id: 5, warnings: [] })],
    }))
    vi.mocked(fetchOfferings).mockResolvedValue([{ ...septOffering, warnings: ['A test advisory'] }])
    renderPage('/espp?section=summary')
    const tab = await screen.findByRole('tab', { name: 'Lots', description: '3 checks to review' })
    expect(tab.querySelector('.local-section-badge')?.textContent).toBe('3 to review')
    expect(tab.querySelector('.local-section-badge')?.getAttribute('data-tone')).toBe('warn')
  })

  it('waits for both lists: flagged lots alone, with the offerings still loading, show nothing', async () => {
    vi.mocked(fetchLots).mockResolvedValue(lotsResponse({ lots: [lot({ warnings: ['A test warning'] })] }))
    vi.mocked(fetchOfferings).mockReturnValue(new Promise(() => {}))
    renderPage('/espp?section=lots')
    expect(await screen.findByRole('list', { name: 'Lot checks' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Lots' }).querySelector('.local-section-badge')).toBeNull()
  })

  it('shows no badge when nothing is flagged, or while the lists load', async () => {
    renderPage('/espp?section=summary')
    await waitFor(() => expect(vi.mocked(fetchOfferings)).toHaveBeenCalled())
    await screen.findByRole('tab', { name: 'Lots' })
    expect(document.querySelector('.local-section-badge')).toBeNull()
    cleanup()
    vi.mocked(fetchLots).mockReturnValue(new Promise(() => {}))
    vi.mocked(fetchOfferings).mockReturnValue(new Promise(() => {}))
    renderPage('/espp?section=summary')
    expect(screen.getByRole('tab', { name: 'Lots' }).querySelector('.local-section-badge')).toBeNull()
  })
})

// Quiet rows (2026-12-16 secondary tabs UX spec §3): Edit on hover, the rest behind the row's kebab.
describe('EsppPage — the lots’ and offerings’ row actions (spec §3.4)', () => {
  const renderWithToasts = () =>
    render(<ToastProvider><MemoryRouter initialEntries={['/espp?section=lots']}><EsppPage /></MemoryRouter></ToastProvider>)
  const lotRow = (id: number) => document.querySelector<HTMLElement>(`tr[data-lot-id="${id}"]`) as HTMLElement
  /** The menu's items as they read, links and buttons alike, in order. */
  const itemsOf = (row: HTMLElement) =>
    [...(row.querySelector('.row-action-menu') as HTMLElement).querySelectorAll('a, button')].map((item) => item.textContent)

  it('puts a lot’s Edit first, then Model sale → (unsold lots only) and Delete, last, in the menu', async () => {
    renderPage('/espp?section=lots')
    await screen.findByText('$10,720.49')
    for (const id of [1, 2, 3, 4]) {
      const cell = lotRow(id).querySelector(':scope > td.row-actions') as HTMLElement
      expect([...cell.children].map((child) => child.className)).toEqual(['row-actions-group'])
      const edit = within(cell).getByRole('button', { name: /^Edit lot from / })
      const more = within(cell).getByRole('button', { name: /^More actions for lot from / })
      expect(edit.classList.contains('row-action-primary')).toBe(true)
      expect(edit.nextElementSibling).toBe(more)
      expect(more.getAttribute('popovertarget')).toBe(cell.querySelector('.row-action-menu')?.id)
    }
    expect(itemsOf(lotRow(1))).toEqual(['Model sale →', 'Delete'])
    expect(itemsOf(lotRow(4))).toEqual(['Model sale →', 'Delete'])
    expect(itemsOf(lotRow(2))).toEqual(['Delete'])
    // The link stays a link, an item of the menu; Delete is the danger, last.
    const link = within(lotRow(1)).getByRole('link', { name: 'Model sale →' })
    expect(link.classList.contains('row-action-item')).toBe(true)
    expect(within(lotRow(1)).getByRole('button', { name: /^Delete lot from / }).classList.contains('row-action-danger')).toBe(true)
  })

  it('puts an offering’s Edit first and Delete alone in the menu', async () => {
    renderPage('/espp?section=lots')
    const more = await screen.findByRole('button', { name: 'More actions for offering from Sep 1, 2023' })
    const edit = screen.getByRole('button', { name: 'Edit offering from Sep 1, 2023' })
    expect(edit.classList.contains('row-action-primary')).toBe(true)
    expect(edit.nextElementSibling).toBe(more)
    const menu = screen.getByRole('group', { name: 'More actions for offering from Sep 1, 2023' })
    expect([...menu.querySelectorAll('button')].map((item) => item.getAttribute('aria-label'))).toEqual([
      'Delete offering from Sep 1, 2023',
    ])
  })

  it('shuts the lots’ kebabs while a delete is in flight: the menu cannot open', async () => {
    const pending = deferred<{ batchId: string | null }>()
    vi.mocked(deleteLot).mockReturnValueOnce(pending.promise)
    renderWithToasts()
    await screen.findByText('$10,720.49')
    const more = lotRow(4).querySelector('[data-row-more]') as HTMLElement
    expect(more.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(within(lotRow(1)).getByRole('button', { name: /^Delete lot from / }))
    expect(more.getAttribute('aria-disabled')).toBe('true')
    const press = new MouseEvent('click', { bubbles: true, cancelable: true })
    more.dispatchEvent(press)
    expect(press.defaultPrevented).toBe(true)
    await act(async () => pending.resolve({ batchId: null }))
    await waitFor(() => expect(more.getAttribute('aria-disabled')).toBeNull())
  })

  it('lands a lot delete’s caret on the neighbour’s kebab', async () => {
    vi.mocked(fetchLots).mockResolvedValueOnce(lotsResponse())
      .mockResolvedValueOnce(lotsResponse({ lots: [soldQualifiedLot, soldUnqualifiedLot, countdownLot] }))
    renderWithToasts()
    await screen.findByText('$10,720.49')
    fireEvent.click(within(lotRow(1)).getByRole('button', { name: /^Delete lot from / }))
    await screen.findByRole('button', { name: 'Undo' })
    expect(document.activeElement).toBe(lotRow(2).querySelector('[data-row-more]'))
  })

  it('lands an offering delete’s caret on the neighbour’s kebab, and an Undo’s on the restored row’s', async () => {
    const reset: EsppOfferingOut = { id: 2, offering_start: '2025-09-02', subscription_price: '167.02000', notes: 'reset' }
    vi.mocked(fetchOfferings).mockResolvedValueOnce([septOffering, reset]).mockResolvedValueOnce([reset])
      .mockResolvedValueOnce([septOffering, reset])
    renderWithToasts()
    fireEvent.click(await screen.findByRole('button', { name: 'Delete offering from Sep 1, 2023' }))
    const undo = await screen.findByRole('button', { name: 'Undo' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions for offering from Sep 2, 2025' }))
    fireEvent.click(undo)
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions for offering from Sep 1, 2023' })),
    )
  })
})
