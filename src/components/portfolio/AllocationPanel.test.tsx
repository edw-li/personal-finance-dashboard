import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchAllocationData, fetchClassifications, fetchEmployerExposure, saveClassification } from '../../api/allocation'
import type { AllocationData, AllocationMember, EmployerExposure, SecurityClassification } from '../../api/allocation'
import { expectInDocumentOrder } from '../../testing/domOrder'
import { installRealisticFocus } from '../../testing/realisticFocus'
import type { ExplainSelectionRequest } from '../../types/metrics'
import DetailPanelProvider, { useDetailPanel } from '../details/DetailPanelProvider'
import type { DetailPanelRequest } from '../details/DetailPanelProvider'
import { onExplainSelection } from '../details/explainSelection'
import AllocationPanel from './AllocationPanel'

vi.mock('../details/DetailPanelProvider', async (original) => ({
  ...await original<typeof import('../details/DetailPanelProvider')>(),
  useDetailPanel: vi.fn(() => null),
}))
vi.mock('../../api/allocation', async (original) => ({
  ...await original<typeof import('../../api/allocation')>(),
  fetchAllocationData: vi.fn(), fetchClassifications: vi.fn(), fetchEmployerExposure: vi.fn(), saveClassification: vi.fn(),
}))
// What the mock donut sends on a click: a test sets it (the click params echarts would hand the card).
const click = vi.hoisted(() => ({ params: {} as Record<string, unknown> }))
// echarts is never rendered in jsdom (house law); the marker exposes the slice NAMES the donut draws.
vi.mock('../EChart', async () => {
  const { createElement } = await import('react')
  return {
    default: ({ option, ariaLabel, onClick }: { option: { series?: { data?: { name: string }[] }[] }; ariaLabel?: string; onClick?: (params: Record<string, unknown>) => void }) =>
      createElement('div', { 'data-testid': 'echart', 'aria-label': ariaLabel, 'data-names': (option.series?.[0]?.data ?? []).map((d) => d.name).join('|'), onClick: () => onClick?.({ ...click.params }) }),
  }
})

const member = (ticker: string, id: number): AllocationMember => ({
  security_id: id, ticker, name: `${ticker} fund`, account: null, shares: '10', market_value: '150.00',
  quoted_at: '2026-09-10T00:00:00Z', classification_source: 'Existing security records', classification_reviewed_at: null,
})
const DATA: AllocationData = {
  by: 'asset_class', scope_key: 'household', total_market_value: '500.00', as_of: '2026-09-10T00:00:00Z',
  latest_quote_at: '2026-09-10T00:00:00Z', source_href: '/portfolio?section=holdings',
  slices: [
    { key: 'equity', label: 'Equity', market_value: '200.00', weight_pct: '0.4', holdings: 1, is_unknown: false, members: [member('NVDA', 1)] },
    { key: '__unknown__', label: 'Unknown', market_value: '300.00', weight_pct: '0.6', holdings: 2, is_unknown: true, members: [member('VFFSX', 2), member('FXAIX', 3)] },
  ],
  coverage: { holding_count: 3, priced_count: 3, unpriced_count: 0, classified_count: 1, classified_market_value: '200.00',
    unknown_market_value: '300.00', classified_weight_pct: '0.4', unpriced_holdings: [], warnings: [] },
  target_set: null, draft_target_set: null, drift: [],
}
const row = (id: number, ticker: string, over: Partial<SecurityClassification> = {}): SecurityClassification => ({
  security_id: id, ticker, name: `${ticker} fund`, holding_type: 'mutual_fund', asset_class: null, industry: null, geography: null,
  source: 'Existing security records', note: null, reviewed_at: null, industry_available: false, ...over,
})
const ROWS = [row(2, 'VFFSX'), row(3, 'FXAIX'), row(1, 'NVDA', { holding_type: 'stock', asset_class: 'equity', geography: 'us', industry: 'Semis', reviewed_at: '2026-09-01T00:00:00Z', industry_available: true })]
const EMPLOYER: EmployerExposure = { ticker: null, scope_key: 'household', as_of: '2026-09-10', quoted_at: null, held_shares: '0', held_value: null,
  held_weight_pct: null, priced_portfolio_value: '500.00', unvested_shares: 0, unvested_value: null, unvested_scope: 'primary', warnings: [] }

beforeEach(() => {
  // Re-pinned every test: vi.clearAllMocks() clears CALLS, not implementations, so one test's
  // panel API would otherwise route the next test's selection into a panel that is not there.
  vi.mocked(useDetailPanel).mockReturnValue(null)
  vi.mocked(fetchAllocationData).mockResolvedValue(DATA)
  vi.mocked(fetchClassifications).mockResolvedValue(ROWS)
  vi.mocked(fetchEmployerExposure).mockResolvedValue(EMPLOYER)
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

const renderPanel = () => render(<MemoryRouter><AllocationPanel holdings={[]} onSelectTicker={vi.fn()} /></MemoryRouter>)

describe('AllocationPanel — one card', () => {
  it('links a category to all its visible holdings without opening details or editing them', async () => {
    const { container } = renderPanel()
    const category = await screen.findByRole('button', { name: 'Unclassified' })
    const tickers = container.querySelectorAll('.classification-table .ticker')
    expect(tickers.length).toBeGreaterThan(0)
    fireEvent.focus(category)
    expect(category.closest('tr')?.querySelector('.allocation-symbols')?.textContent).toBe('VFFSX · FXAIX')
    const related = container.querySelectorAll('.classification-table tr[data-related] .ticker')
    expect(Array.from(related, node => node.textContent)).toEqual(['VFFSX', 'FXAIX'])
    fireEvent.blur(category)
    expect(container.querySelector('[data-related]')).toBeNull()
    expect(container.querySelector('.allocation-members')).toBeNull()
    expect(saveClassification).not.toHaveBeenCalled()
  })

  it('renders the donut with the coverage line and the ranked table as its aside, spelling Unclassified', async () => {
    const { container } = renderPanel()
    await screen.findByLabelText('Portfolio allocation by asset class')
    expect(container.querySelector('.allocation-overview-grid')).toBeNull()
    expect(container.querySelector('.allocation-ranked')).toBeNull()
    const card = screen.getByLabelText('Portfolio allocation by asset class').closest('.chart-card') as HTMLElement
    const aside = card.querySelector('.allocation-aside') as HTMLElement
    expect(aside).not.toBeNull()
    expect(aside.querySelector('.allocation-coverage-line')?.textContent).toBe('3 of 3 holdings priced · 40.0% of priced value classified')
    expect([...aside.querySelectorAll('.allocation-ranked-table tbody th button')].map((b) => b.textContent)).toEqual(['Equity', 'Unclassified'])
    expect(screen.getByTestId('echart').getAttribute('data-names')).toBe('Equity|Unclassified')
    // The coverage-count caveat belongs to books with unpriced holdings only (§14, C5).
    expect(screen.queryByText(/Missing-price value cannot be estimated/)).toBeNull()
    expect(screen.queryByText('Missing quotes (0)')).toBeNull()
  })

  // 2026-09-25 polish spec §3.6 (PE-20): the ranked list scrolls in a capped box under a pinned header
  // instead of growing the card by up to 294px when the breakdown has many categories.
  it('presents the priced total and a direct editor shortcut even with no active target', async () => {
    const actual = await vi.importActual<typeof import('../details/DetailPanelProvider')>('../details/DetailPanelProvider')
    vi.mocked(useDetailPanel).mockImplementation(actual.useDetailPanel)
    render(<MemoryRouter><DetailPanelProvider><AllocationPanel holdings={[]} onSelectTicker={vi.fn()} /></DetailPanelProvider></MemoryRouter>)
    const trigger = await screen.findByRole('button', { name: /Set allocation targets/ })
    expect(document.querySelector('.allocation-figure .allocation-total')?.textContent).toContain('Priced total')
    expect(document.querySelectorAll('.allocation-legend > div')).toHaveLength(2)
    expect(document.querySelector('.weight-target')).toBeNull()
    fireEvent.click(trigger)
    const dialog = screen.getByRole('dialog', { name: 'Allocation targets — Asset class' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close editor' }))
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })

  it('puts the ranked list in a named, capped table box inside the aside', async () => {
    renderPanel()
    await screen.findByLabelText('Portfolio allocation by asset class')
    const box = screen.getByRole('region', { name: 'Allocation categories' })
    const bars = box.querySelectorAll<HTMLElement>('.portfolio-weight-track > span')
    expect(Array.from(bars, bar => bar.style.width)).toEqual(['40%', '60%'])
    expect(Array.from(bars, bar => bar.style.backgroundColor)).toEqual(['var(--chart-1)', 'var(--other-series)'])
    expect(box.classList.contains('table-scroll')).toBe(true)
    expect(box.classList.contains('allocation-table-scroll')).toBe(true)
    expect(box.parentElement?.classList.contains('allocation-aside')).toBe(true)
    expect(box.firstElementChild?.classList.contains('allocation-ranked-table')).toBe(true)
  })

  // Two columns from the first paint (P2 review round 5): an aside that only appears with the data
  // let the card reflow from one column to two under the reader.
  it('reserves the aside column while the first payload is in flight', async () => {
    vi.mocked(fetchAllocationData).mockReturnValue(new Promise(() => {}))
    const { container } = renderPanel()
    expect(container.querySelector('.chart-card-with-aside')).not.toBeNull()
    expect(container.querySelector('.chart-card-aside .skeleton')).not.toBeNull()
    // The real aside's furniture is not faked — no coverage sentence, no ranked table.
    expect(container.querySelector('.allocation-ranked-table')).toBeNull()
  })

  it('shows the Missing-quotes disclosure and the caveat only when holdings are unpriced', async () => {
    vi.mocked(fetchAllocationData).mockResolvedValue({ ...DATA, coverage: { ...DATA.coverage, holding_count: 4, unpriced_count: 1,
      unpriced_holdings: [{ ...member('GAP', 9), market_value: null, quoted_at: null }] } })
    renderPanel()
    await screen.findByLabelText('Portfolio allocation by asset class')
    expect(screen.getByText(/Missing-price value cannot be estimated/)).toBeTruthy()
    expect(screen.getByText('Missing quotes (1)').closest('details.disclosure')).not.toBeNull()
  })

  // The Holdings treemap groups by the industry this card edits, so the page has to hear about it
  // (P2 review round 3).
  it('tells the page when a classification changed so other views can refetch', async () => {
    vi.mocked(saveClassification).mockResolvedValue({ data: ROWS[0], headers: new Headers() })
    const onClassificationsChanged = vi.fn()
    render(<MemoryRouter><AllocationPanel holdings={[]} onSelectTicker={vi.fn()} onClassificationsChanged={onClassificationsChanged} /></MemoryRouter>)
    fireEvent.change(await screen.findByLabelText('VFFSX asset class'), { target: { value: 'equity' } })
    await waitFor(() => expect(onClassificationsChanged).toHaveBeenCalled())
  })

  // 2026-12-16 secondary tabs spec §4: reading first, upkeep last — the allocation card, its one caveat,
  // employer equity, then the targets and the Security classifications card.
  it('orders the view allocation → unclassified note → employer equity → targets → Security classifications', async () => {
    renderPanel()
    await screen.findByLabelText('Portfolio allocation by asset class')
    await screen.findByRole('region', { name: 'Employer equity exposure' })
    expectInDocumentOrder(
      screen.getByLabelText('Portfolio allocation by asset class').closest('.chart-card') as HTMLElement,
      document.querySelector('.allocation-review') as HTMLElement,
      screen.getByRole('region', { name: 'Employer equity exposure' }),
      screen.getByRole('region', { name: 'Allocation targets' }),
      screen.getByRole('region', { name: 'Security classifications' }),
    )
  })

  it('draws the unclassified note as an advisory row, not a card, its classify button a plain one (spec §4)', async () => {
    renderPanel()
    const classify = await screen.findByRole('button', { name: 'Classify these 2 holdings' })
    const note = document.querySelector('.allocation-review') as HTMLElement
    expect(note.contains(classify)).toBe(true)
    expect(note.classList.contains('card')).toBe(false)
    expect(note.textContent).toContain('$300.00 unclassified')
    expect(classify.classList.contains('button')).toBe(true)
    expect(classify.classList.contains('button-primary')).toBe(false)
  })

  it('rests the Security classifications card closed, its editor mounted but not shown (spec §4)', async () => {
    renderPanel()
    await screen.findByLabelText('VFFSX asset class')
    const toggle = screen.getByRole('button', { name: 'Review classifications' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('combobox', { name: 'VFFSX asset class' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'Classification filter' })).toBeNull()
  })

  it('the note’s "Classify these 2 holdings" opens the closed card, pins the chip, scrolls it in and focuses a select', async () => {
    const scrollIntoView = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', { value: scrollIntoView, configurable: true, writable: true })
    try {
      renderPanel()
      const classify = await screen.findByRole('button', { name: 'Classify these 2 holdings' })
      await screen.findByLabelText('VFFSX asset class')
      // The reader had opened the card on All, then put it away.
      fireEvent.click(screen.getByRole('button', { name: 'Review classifications' }))
      // Scoped to the chip group: the ranked table's own "Unclassified" category button would
      // otherwise match the same prefix.
      fireEvent.click(within(screen.getByRole('group', { name: 'Classification filter' })).getByRole('button', { name: /^All/ }))
      expect(screen.getByLabelText('NVDA asset class')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Hide classifications' }))
      expect(screen.queryByRole('group', { name: 'Classification filter' })).toBeNull()
      fireEvent.click(classify)
      expect(screen.getByRole('button', { name: 'Hide classifications' }).getAttribute('aria-expanded')).toBe('true')
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
      const chips = within(screen.getByRole('group', { name: 'Classification filter' }))
      expect(chips.getByRole('button', { name: /^Unclassified/ }).getAttribute('aria-pressed')).toBe('true')
      expect(screen.queryByLabelText('NVDA asset class')).toBeNull()
      expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'VFFSX asset class' }))
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    }
  })

  it('the Unclassified slice’s "Classify these 2 holdings" opens the closed card and focuses a select (spec §4)', async () => {
    renderPanel()
    await screen.findByLabelText('VFFSX asset class')
    fireEvent.click(screen.getByRole('button', { name: 'Unclassified' }))
    const detail = document.querySelector('.chart-inline-selection') as HTMLElement
    fireEvent.click(within(detail).getByRole('button', { name: 'Classify these 2 holdings' }))
    expect(screen.getByRole('button', { name: 'Hide classifications' }).getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'VFFSX asset class' }))
  })

  // In overlay or reading mode the page under the panel is inert, so focusing a select there is a
  // no-op the user reads as a dead button (P2 review round 4). The panel goes first.
  it('closes the detail panel before it reaches for the classifications card', async () => {
    const order: string[] = []
    const close = vi.fn(() => order.push('close'))
    vi.mocked(useDetailPanel).mockReturnValue({ activeId: 'slice', mode: 'overlay', open: vi.fn(), update: vi.fn(), close, back: vi.fn(), setMode: vi.fn() } as never)
    const scrollIntoView = vi.fn(() => order.push('scroll'))
    Object.defineProperty(Element.prototype, 'scrollIntoView', { value: scrollIntoView, configurable: true, writable: true })
    try {
      renderPanel()
      fireEvent.click(await screen.findByRole('button', { name: 'Classify these 2 holdings' }))
      expect(close).toHaveBeenCalled()
      expect(order).toEqual(['close', 'scroll'])
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    }
  })

  it('selecting the Unclassified slice puts the classify action ahead of the Open buttons', async () => {
    renderPanel()
    await screen.findByLabelText('Portfolio allocation by asset class')
    fireEvent.click(screen.getByRole('button', { name: 'Unclassified' }))
    const detail = document.querySelector('.chart-inline-selection') as HTMLElement
    expect(detail).not.toBeNull()
    expect(screen.getByRole('article', { name: 'Unclassified selected values' })).toBeTruthy()
    const labels = [...detail.querySelectorAll('button')].map((b) => b.textContent)
    expect(labels.indexOf('Classify these 2 holdings')).toBeGreaterThan(-1)
    expect(labels.indexOf('Classify these 2 holdings')).toBeLessThan(labels.indexOf('Open VFFSX'))
    expect(labels).toContain('Open FXAIX')
  })

  // "Classify these N holdings" is the asset-class card's verb. On Industry, Account or Geography
  // the catch-all is the server's own missing fact and the classifications card cannot close it —
  // a button there would filter and focus a control for a different question (P2 review round 1).
  it('keeps the wire’s catch-all word and offers no classify action on another dimension', async () => {
    vi.mocked(fetchAllocationData).mockImplementation((by) => Promise.resolve(by === 'industry'
      ? { ...DATA, by: 'industry', slices: [
          { ...DATA.slices[0], key: 'semis', label: 'Semiconductors' },
          { ...DATA.slices[1], label: 'Unknown industry' }] }
      : DATA))
    renderPanel()
    await screen.findByRole('button', { name: 'Classify these 2 holdings' })
    fireEvent.click(within(screen.getByRole('group', { name: 'Allocation dimension' })).getByRole('button', { name: 'Industry' }))
    await screen.findByLabelText('Portfolio allocation by industry')
    const aside = document.querySelector('.allocation-aside') as HTMLElement
    expect([...aside.querySelectorAll('.allocation-ranked-table tbody th button')].map((b) => b.textContent))
      .toEqual(['Semiconductors', 'Unknown industry'])
    expect(screen.queryByRole('button', { name: /^Classify these/ })).toBeNull()
    // …nor behind the slice detail, where the same button used to sit first.
    fireEvent.click(screen.getByRole('button', { name: 'Unknown industry' }))
    const detail = document.querySelector('.chart-inline-selection') as HTMLElement
    expect(detail.textContent).not.toContain('Classify these')
    expect(detail.textContent).toContain('Open VFFSX')
  })

  it('an Equity selection carries no classify action', async () => {
    renderPanel()
    await screen.findByLabelText('Portfolio allocation by asset class')
    fireEvent.click(screen.getByRole('button', { name: 'Equity' }))
    const detail = document.querySelector('.chart-inline-selection') as HTMLElement
    expect(detail.textContent).not.toContain('Classify these')
    expect(detail.textContent).toContain('Open NVDA')
  })
})

// I10 with the real panel in the real dialog layer (2026-12-09 dialog surfaces spec #14): the targets form's
// Classify runs the panel's own classify, which puts the dialog layer away (detailPanel.close()) and sends
// the caret to the classifications card; the typed targets wait in the kept-mounted form for the next press.
describe('AllocationPanel — the targets dialog and Classify', () => {
  it('keeps the typed targets through Classify, the caret on the first Unclassified select', async () => {
    const actual = await vi.importActual<typeof import('../details/DetailPanelProvider')>('../details/DetailPanelProvider')
    vi.mocked(useDetailPanel).mockImplementation(actual.useDetailPanel)
    const restoreFocus = installRealisticFocus()
    try {
      render(<MemoryRouter><DetailPanelProvider><AllocationPanel holdings={[]} onSelectTicker={vi.fn()} /></DetailPanelProvider></MemoryRouter>)
      await screen.findByLabelText('VFFSX asset class')
      const trigger = await screen.findByRole('button', { name: 'Set targets' })
      fireEvent.click(trigger)
      const dialog = screen.getByRole('dialog', { name: 'Allocation targets — Asset class' })
      fireEvent.change(within(dialog).getByLabelText('Equity target percent'), { target: { value: '55' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Classify these 2 holdings' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      // The closed card opened first (2026-12-16 secondary tabs spec §4), so the caret has somewhere to go.
      expect(screen.getByRole('button', { name: 'Hide classifications' }).getAttribute('aria-expanded')).toBe('true')
      expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'VFFSX asset class' }))
      fireEvent.click(trigger)
      const reopened = screen.getByRole('dialog', { name: 'Allocation targets — Asset class' })
      expect((within(reopened).getByLabelText('Equity target percent') as HTMLInputElement).value).toBe('55')
    } finally {
      restoreFocus()
    }
  })
})

// 2026-12-09 dialog polish spec §8.1 (D42, as amended): the donut's slice IS the selection, so its dialog's title dot
// is the colour the donut drew it in. An aside row has no click to read and carries none. Paint only: the assistant
// never hears of it.
describe('AllocationPanel — the title dot (D42)', () => {
  it("dots a slice's dialog in the colour the donut drew it, an aside row's in none, and tells the assistant neither", async () => {
    const actual = await vi.importActual<typeof import('../details/DetailPanelProvider')>('../details/DetailPanelProvider')
    // The real provider, every request it is handed recorded; one wrapper per real `open`, so the card's effects
    // keep stable dependencies.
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
      render(<MemoryRouter><DetailPanelProvider><AllocationPanel holdings={[]} onSelectTicker={vi.fn()} /></DetailPanelProvider></MemoryRouter>)
      await screen.findByLabelText('Portfolio allocation by asset class')
      click.params = { data: { allocationKey: 'equity' }, color: '#3b82c4', borderColor: '#2a2f3a' }
      fireEvent.click(screen.getByTestId('echart'))
      const dialog = screen.getByRole('dialog', { name: 'Equity' })
      expect(requests.at(-1)).toMatchObject({ title: 'Equity', accent: '#3b82c4' })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Explain selection' }))
      expect(asked).toHaveLength(1)
      expect(asked[0].selection).not.toHaveProperty('color')
      expect(JSON.stringify(asked[0])).not.toContain('#3b82c4')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Close details' }))
      fireEvent.click(within(document.querySelector('.allocation-aside') as HTMLElement).getByRole('button', { name: 'Unclassified' }))
      expect(screen.getByRole('dialog', { name: 'Unclassified' })).toBeTruthy()
      expect(requests.at(-1)?.title).toBe('Unclassified')
      expect(requests.at(-1)?.accent).toBeUndefined()
    } finally {
      stop()
      click.params = {}
    }
  })
})

it('plots only saved target percentages against fractional weights and keeps the signed point gap', async () => {
  vi.mocked(fetchAllocationData).mockResolvedValue({
    ...DATA, target_set: { id: 1, scope_key: DATA.scope_key, dimension: DATA.by, state: 'active', updated_at: '',
      targets: [{ key: 'equity', target_pct: '35', tolerance_pp: '2' }] },
    drift: [{ key: 'equity', label: 'Equity', market_value: '200.00', weight_pct: '0.4', target_pct: '35',
      tolerance_pp: '2', drift_pp: '5', drift_amount: '25', outside_tolerance: true, has_unpriced: false }],
  })
  renderPanel()
  expect(await screen.findByText('No saved target')).toBeTruthy()
  expect(document.querySelectorAll('.weight-target')).toHaveLength(1)
  expect(document.querySelector<HTMLElement>('.weight-target')?.style.left).toBe('35%')
  expect(document.querySelector('.allocation-gap .outside')?.textContent).toContain('+5.00')
})
