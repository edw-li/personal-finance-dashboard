import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChartSelection, MetricEvidence } from '../../types/metrics'
import StatTile from '../StatTile'
import DetailPanelProvider from './DetailPanelProvider'
import type { DetailPanelRequest } from './DetailPanelProvider'
import MetricInspector, { formatEvidenceValue, MetricInfoButton } from './MetricInspector'
import SelectionDetail from './SelectionDetail'
import { explainSelection, onExplainSelection } from './explainSelection'

// Every request handed to the real provider, to read what it asked for (the dialog's size).
const requests = vi.hoisted(() => [] as DetailPanelRequest[])
vi.mock('./DetailPanelProvider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./DetailPanelProvider')>()
  const wrapped = new WeakMap<object, (request: DetailPanelRequest) => void>()
  return {
    ...actual,
    useDetailPanel: () => {
      const api = actual.useDetailPanel()
      if (api === null) return null
      let open = wrapped.get(api.open)
      if (open === undefined) {
        const real = api.open
        open = (request: DetailPanelRequest) => { requests.push(request); real(request) }
        wrapped.set(api.open, open)
      }
      return { ...api, open }
    },
  }
})

const evidence: MetricEvidence = {
  id: 'living_spending_previous_12', definition_version: 'spending-v1', label: 'Previous 12 months', definition: 'Eligible living spending before the selected month.', value: '123.45', unit: 'USD', scope: 'household', completeness: 'mixed',
  window: { from: '2025-08-01', to: '2026-07-01', included: ['2026-06-01', '2026-07-01'], excluded: [{ month: '2026-05-01', reason: 'Take-home missing' }], unreviewed_history_count: 1 },
  components: [{ label: 'Living spending', value: '246.90', unit: 'USD' }], source_link: '/spending?month=2026-08', source_label: 'Open August', as_of: '2026-09-12', warnings: ['Two months contribute.'],
}
afterEach(cleanup)
describe('metric receipts and captured questions', () => {
  it('keeps explicit election precision while normal amounts retain familiar formatting', () => {
    expect(formatEvidenceValue('0.123456789', 'ratio', 7)).toBe('12.3456789%')
    expect(formatEvidenceValue('123.45', 'USD')).toBe('$123.45')
    expect(formatEvidenceValue('0.123456789', 'ratio', 99)).toBe('12.35%')
    render(<MetricInspector evidence={{ ...evidence, value: '0.123456789', unit: 'ratio', display_precision: 7 }} />)
    expect(screen.getByText('12.3456789%')).toBeTruthy()
  })
  it('shows exact window, inclusion/exclusion, source and historical basis', () => {
    render(<MetricInspector evidence={evidence} />)
    expect(screen.getByText('$123.45')).toBeTruthy()
    expect(screen.getByText('2025-08-01 to 2026-07-01')).toBeTruthy()
    expect(screen.getByText('Take-home missing')).toBeTruthy()
    expect(screen.getByText('1 included month is unreviewed history.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open August' }).getAttribute('href')).toBe('/spending?month=2026-08')
  })
  it('pairs each amount with just its own receipt, leaving tiles without evidence inert', () => {
    render(<>
      <StatTile label="Current" value="$5" />
      <StatTile label="Average" value="$123" evidence={evidence} />
      <StatTile label="Earlier" value="$6" evidence={{ ...evidence, id: 'other', label: 'Earlier' }} />
    </>)
    fireEvent.click(screen.getByText('$5'))
    expect(screen.queryByRole('article')).toBeNull()
    fireEvent.click(screen.getByText('$123'))
    expect(screen.getByRole('article', { name: 'Previous 12 months calculation' })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /About this number/ })).toHaveLength(2)
  })

  it('opens from the figure and refreshes the visible receipt when its source changes', () => {
    const { rerender } = render(<DetailPanelProvider><MetricInfoButton evidence={evidence} /></DetailPanelProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'About this number: Previous 12 months' }))
    expect(screen.getByText('$123.45')).toBeTruthy()
    // The header's title IS the metric; "About this number" as a subtitle said it twice (spec §4).
    expect(document.querySelector('.detail-panel-heading p')).toBeNull()
    rerender(<DetailPanelProvider><MetricInfoButton evidence={{ ...evidence, value: '140.50' }} /></DetailPanelProvider>)
    expect(screen.getByText('$140.50')).toBeTruthy()
    expect(screen.queryByText('$123.45')).toBeNull()
  })
  // 2026-12-09 dialog surfaces spec §5.3: the receipt takes the explain layout — the figure block first,
  // then the definition as About, then the rows — and nothing is added or removed.
  it('lays the receipt out as an explain dialog: the figure, the definition as About, then the rows', () => {
    const { container } = render(<MetricInspector evidence={evidence} />)
    const article = container.querySelector('article.metric-inspector') as HTMLElement
    expect(article.classList.contains('explain')).toBe(true)
    const [figure, about, rows] = Array.from(article.children)
    expect(figure.className).toBe('explain-figure')
    expect(figure.querySelector('.metric-inspector-value.explain-figure-value')?.textContent).toBe('$123.45')
    expect(figure.querySelector('.explain-figure-label')).toBeNull() // the dialog's title already names it
    expect(about.matches('p.metric-inspector-definition.explain-about')).toBe(true)
    expect(about.textContent).toBe('Eligible living spending before the selected month.')
    expect(about.getAttribute('title')).toBe('Metric living_spending_previous_12, definition spending-v1')
    expect(Array.from(rows.querySelectorAll(':scope > div > dt')).map((term) => term.textContent))
      .toEqual(['Scope', 'Data status', 'Period', 'Months included', 'As of'])
    // Every other part it showed still shows, in its place.
    expect(Array.from(article.querySelectorAll('h3')).map((heading) => heading.textContent))
      .toEqual(['Components', 'Included months', 'Excluded months', 'Data notes'])
    expect(screen.getByRole('link', { name: 'Open August' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Explain this number' })).toBeTruthy()
  })
  it('opens its dialog at size m', () => {
    requests.length = 0
    render(<DetailPanelProvider><MetricInfoButton evidence={evidence} /></DetailPanelProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'About this number: Previous 12 months' }))
    expect(screen.getByRole('dialog', { name: 'Previous 12 months' })).toBeTruthy()
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ id: 'metric:living_spending_previous_12', title: 'Previous 12 months', size: 'm' })
  })
  it('copies scope, period and scenario before a later navigation or edit', () => {
    const receive = vi.fn()
    const stop = onExplainSelection(receive)
    const selection: ChartSelection = { kind: 'projection', id: '2030', date: '2030-01-01', label: '2030', scope: 2, values: [{ label: 'Balance', value: '1000', unit: 'USD' }], scenario: { contribution: 500 } }
    explainSelection(selection, 'Planning')
    selection.scenario!.contribution = 900
    expect(receive.mock.calls[0][0]).toMatchObject({ chartTitle: 'Planning', selection: { scope: 2, date: '2030-01-01', scenario: { contribution: 500 } } })
    stop()
  })
  it('speaks the data status and component labels as sentences and keeps the definition id as a tooltip', () => {
    const { container } = render(<MetricInspector evidence={{ ...evidence, components: [
      { label: 'pre_tax', value: '10', unit: 'USD' },
      { label: 'liability', value: '-5', unit: 'USD', included: false },
    ] }} />)
    // Row label and value (2026-09-13 spec §5): "Basis: mixed" → "Data status: Mixed sources".
    expect(screen.getByText('Data status').nextElementSibling?.textContent).toBe('Mixed sources')
    expect(screen.queryByText('Basis')).toBeNull()
    expect(screen.getByText('Pre tax')).toBeTruthy()
    expect(screen.getByText('Liability (excluded)')).toBeTruthy()
    // The developer footer is gone from the visible receipt; support still has the id on hover.
    expect(screen.queryByText(/Definition:/)).toBeNull()
    expect(container.querySelector('.metric-inspector-definition')?.getAttribute('title'))
      .toBe('Metric living_spending_previous_12, definition spending-v1')
  })
  it('SelectionDetail states the selection once — Scope is a receipt row, no leading paragraph', () => {
    const selection: ChartSelection = { kind: 'period', id: 'aug', period: '2026-08-01', label: 'August', scope: 'household', values: [{ label: 'Net worth', value: 200, unit: 'USD' }] }
    const { container } = render(<SelectionDetail selection={selection} chartTitle="Net worth" />)
    // The panel header already says "August" (audit B5: the label appeared three times in 120px).
    expect(container.querySelector('article > p')).toBeNull()
    const rows = Array.from(container.querySelectorAll('.metric-receipt-list > div'))
      .map((row) => `${row.querySelector('dt')?.textContent}: ${row.querySelector('dd')?.textContent}`)
    // The explain layout (2026-12-09 dialog surfaces spec §3.4): the value leads as the figure, its
    // label under it; the receipt list keeps Scope and whatever else the selection carries.
    expect(container.querySelector('.explain-figure-value')?.textContent).toBe('$200.00')
    expect(container.querySelector('.explain-figure-label')?.textContent).toBe('Net worth')
    expect(rows).toEqual(['Scope: Household'])
  })
  // The calculation hangs off the shared Disclosure (2026-09-13 polish §2.6) — same closed-
  // until-asked behaviour, one grammar with the table twin and the assistant's blocks.
  it('SelectionDetail puts each calculation behind a closed Disclosure', async () => {
    const selection: ChartSelection = { kind: 'period', id: 'aug', period: '2026-08-01', label: 'August', scope: 'household', values: [{ label: 'Net worth', value: 200, unit: 'USD' }], evidence: [evidence] }
    const { container } = render(<SelectionDetail selection={selection} chartTitle="Net worth" />)
    const calc = () => container.querySelector('details.disclosure') as HTMLDetailsElement
    expect(calc().open).toBe(false)
    expect(calc().querySelector(':scope > summary')?.textContent).toBe('Previous 12 months: calculation')
    expect(calc().querySelector(':scope > .disclosure-body > .metric-inspector')).toBeTruthy()
    fireEvent.click(screen.getByText('Previous 12 months: calculation'))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(calc().open).toBe(true)
  })
})
