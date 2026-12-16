import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fetchClassifications } from '../../api/allocation'
import type { HoldingOut } from '../../types/api'
import type { ExplainSelectionRequest } from '../../types/metrics'
import DetailPanelProvider, { useDetailPanel } from '../details/DetailPanelProvider'
import type { DetailPanelRequest } from '../details/DetailPanelProvider'
import { onExplainSelection } from '../details/explainSelection'
import HeatTreemapCard from './HeatTreemapCard'

vi.mock('../../api/allocation', async (original) => ({
  ...await original<typeof import('../../api/allocation')>(),
  fetchClassifications: vi.fn(),
}))
// No panel unless a test hands one over: the card then shows its selection inline, as before.
vi.mock('../details/DetailPanelProvider', async (original) => ({
  ...await original<typeof import('../details/DetailPanelProvider')>(),
  useDetailPanel: vi.fn(() => null),
}))
// What the mock treemap sends on a click: a test sets it (the click params echarts would hand the card).
const click = vi.hoisted(() => ({ params: {} as Record<string, unknown> }))
// echarts is never rendered in jsdom (house law); the option is pinned in allocationChartOptions.test.ts.
vi.mock('../EChart', async () => {
  const { createElement } = await import('react')
  return {
    default: ({ ariaLabel, onClick }: { ariaLabel?: string; onClick?: (params: Record<string, unknown>) => void }) =>
      createElement('div', { 'data-testid': 'echart', 'aria-label': ariaLabel, onClick: () => onClick?.({ ...click.params }) }),
  }
})

const VOO: HoldingOut = {
  security_id: 1, ticker: 'VOO', name: 'Vanguard S&P 500 ETF', industry: 'Index', holding_type: 'etf',
  is_manual_priced: false, shares: '10', avg_cost: '400.00', cost_basis: '4000.00', price: '450.00',
  quoted_at: '2026-08-27T20:00:00Z', price_source: 'yfinance', day_change_pct: '0.0022', day_change_amount: '10.00',
  market_value: '4500.00', weight_pct: '1.0', unrealized_gl: '500.00', unrealized_gl_pct: '0.125', realized_gl: '0.00',
  dividends_collected: '15.00', annual_dividend: '6.00', annual_income: '60.00', yield_pct: '0.0133', yoc_pct: '0.015',
  xirr_pct: '0.09', accounts: ['Fidelity Brokerage'], warnings: [],
}

// A BLOCK body, not an expression: vitest treats a function returned from a hook as that
// hook's teardown, and `mockResolvedValue` returns the mock itself — which would then be
// CALLED after each test, rejecting into nobody's hands in the failure case below.
beforeEach(() => {
  vi.mocked(fetchClassifications).mockResolvedValue([])
  vi.mocked(useDetailPanel).mockReturnValue(null)
  click.params = {}
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('draws the treemap as a plain chart card with its colour key and metric toggle, no accordion', async () => {
  render(<MemoryRouter><HeatTreemapCard holdings={[VOO]} /></MemoryRouter>)
  expect(await screen.findByLabelText('Holdings grouped by known industry and unknown exposure')).toBeTruthy()
  // The colour key is standing copy, so it lives behind the title's ⓘ (2026-12-15 calmer chart cards).
  fireEvent.focus(screen.getByRole('button', { name: /^About Area is priced/ }))
  expect(screen.getByRole('tooltip').textContent).toContain('orange for a loss, blue for a gain, capped at ±50%')
  expect(screen.getByRole('group', { name: 'Heat metric' })).toBeTruthy()
  expect(document.querySelector('details')).toBeNull()
  expect(fetchClassifications).toHaveBeenCalledTimes(1)
})

// The classifications card sets the industry this treemap groups by, and it lives on another view
// (P2 review round 3): without a version to key on, an inline edit never reached these cells.
it('refetches the industry records when the page says a classification changed', async () => {
  const { rerender } = render(<MemoryRouter><HeatTreemapCard holdings={[VOO]} refreshKey={0} /></MemoryRouter>)
  await screen.findByLabelText('Holdings grouped by known industry and unknown exposure')
  expect(fetchClassifications).toHaveBeenCalledTimes(1)
  rerender(<MemoryRouter><HeatTreemapCard holdings={[VOO]} refreshKey={1} /></MemoryRouter>)
  await waitFor(() => expect(fetchClassifications).toHaveBeenCalledTimes(2))
})

it('says so on the card when the industry records cannot be fetched', async () => {
  vi.mocked(fetchClassifications).mockRejectedValue(new Error('records down'))
  render(<MemoryRouter><HeatTreemapCard holdings={[VOO]} /></MemoryRouter>)
  expect((await screen.findByRole('status')).textContent).toContain('Industry records unavailable')
})

// 2026-12-09 dialog polish spec §8.1 (D42, as amended): the tile IS the holding, so its dialog's title dot is the
// colour the treemap drew it in — its performance's. A Table row has no click to read and carries none, a group's
// header selects nothing, and the assistant never hears of the colour.
it("dots a tile's dialog in the colour the tile was drawn in, a Table row's in none, and tells the assistant neither", async () => {
  const actual = await vi.importActual<typeof import('../details/DetailPanelProvider')>('../details/DetailPanelProvider')
  // The real provider, every request it is handed recorded; one wrapper per real `open`, so the card's effects keep
  // stable dependencies.
  const requests: DetailPanelRequest[] = []
  const wrapped = new WeakMap<object, (request: DetailPanelRequest) => void>()
  vi.mocked(useDetailPanel).mockImplementation(() => {
    const api = actual.useDetailPanel()
    if (api === null) return null
    let open = wrapped.get(api.open)
    if (open === undefined) {
      const real = api.open
      open = (request: DetailPanelRequest) => { requests.push(request); real(request) }
      wrapped.set(api.open, open)
    }
    return { ...api, open }
  })
  const asked: ExplainSelectionRequest[] = []
  const stop = onExplainSelection((request) => { asked.push(request) })
  try {
    render(<MemoryRouter><DetailPanelProvider><HeatTreemapCard holdings={[VOO]} /></DetailPanelProvider></MemoryRouter>)
    await screen.findByLabelText('Holdings grouped by known industry and unknown exposure')
    // A group's header: no ticker, so no selection and no dialog.
    click.params = { data: { name: 'Unknown industry' }, color: '#3987e5' }
    fireEvent.click(screen.getByTestId('echart'))
    expect(screen.queryByRole('dialog')).toBeNull()
    click.params = { data: { ticker: 'VOO' }, color: 'rgba(47,107,184,1)', borderColor: '#171a21' }
    fireEvent.click(screen.getByTestId('echart'))
    const dialog = screen.getByRole('dialog', { name: 'VOO' })
    expect(requests.at(-1)).toMatchObject({ title: 'VOO', accent: 'rgba(47,107,184,1)' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Explain selection' }))
    expect(asked).toHaveLength(1)
    expect(asked[0].selection).not.toHaveProperty('color')
    expect(JSON.stringify(asked[0])).not.toContain('rgba(47,107,184,1)')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close details' }))
    fireEvent.click(screen.getByRole('button', { name: 'Table' }))
    fireEvent.click(screen.getByRole('button', { name: 'Inspect VOO' }))
    expect(screen.getByRole('dialog', { name: 'VOO' })).toBeTruthy()
    expect(requests.at(-1)?.title).toBe('VOO')
    expect(requests.at(-1)?.accent).toBeUndefined()
  } finally {
    stop()
  }
})
