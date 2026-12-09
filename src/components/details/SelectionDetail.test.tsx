import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ChartSelection } from '../../types/metrics'
import SelectionDetail from './SelectionDetail'
import { onExplainSelection } from './explainSelection'

afterEach(cleanup)

// The explain layout (2026-12-09 dialog surfaces spec §3.4): figure, share, About, values, flows,
// notes, calculation, actions — top to bottom, each only when it has content.
const rows = (root: ParentNode) => Array.from(root.querySelectorAll('.metric-receipt-list > div'))
  .map((row) => `${row.querySelector('dt')?.textContent}: ${row.querySelector('dd')?.textContent}`)
const table = (name: string) => {
  const found = screen.getByRole('table', { name })
  return Array.from(found.querySelectorAll('tr')).map((tr) => Array.from(tr.children).map((cell) => cell.textContent))
}

const point: ChartSelection = {
  kind: 'point', id: 'wealth::2:Aug', label: 'Aug', scope: 'household',
  values: [{ label: 'Value', value: 130, unit: 'USD' }, { label: 'Cost', value: 95.5, unit: 'USD' }],
}

describe('SelectionDetail — the explain layout', () => {
  it('leads with the figure — the first value in its unit, its label under it — and lists the rest with Scope', () => {
    const { container } = render(<SelectionDetail selection={point} chartTitle="Wealth" />)
    const figure = container.querySelector('.explain-figure')
    expect(figure?.querySelector('.explain-figure-value')?.textContent).toBe('$130.00')
    expect(figure?.querySelector('.explain-figure-label')?.textContent).toBe('Value')
    // The figure is not listed twice.
    expect(rows(container)).toEqual(['Scope: Household', 'Cost: $95.50'])
    // Parts with nothing to say say nothing.
    for (const part of ['.explain-share', '.explain-about', '.explain-heading', '.explain-flow-table', '.explain-notes']) {
      expect(container.querySelector(part)).toBeNull()
    }
  })

  it("makes the clicked series' value the figure wherever the values list it (review C4)", () => {
    // A custom order: the clicked series is not first. The figure follows the click, not the list.
    const clicked: ChartSelection = { ...point, series: 'Cost', values: [{ label: 'Value', value: 130, unit: 'USD' }, { label: 'Cost', value: 95.5, unit: 'USD' }] }
    const { container } = render(<SelectionDetail selection={clicked} chartTitle="Wealth" />)
    expect(container.querySelector('.explain-figure-value')?.textContent).toBe('$95.50')
    expect(container.querySelector('.explain-figure-label')?.textContent).toBe('Cost')
    expect(rows(container)).toEqual(['Scope: Household', 'Value: $130.00'])
  })

  it("prints every value at the tooltip's precision — a fraction as the tooltip's percent", () => {
    const rate: ChartSelection = { kind: 'point', id: 'ladder:Bracket 3:0:Federal', label: 'Federal', series: 'Bracket 3', values: [{ label: 'Bracket 3', value: 0.22, unit: 'ratio', precision: 1 }, { label: 'Effective', value: 0.15, unit: 'ratio', precision: 1 }] }
    const { container } = render(<SelectionDetail selection={rate} chartTitle="Marginal ladder" />)
    expect(container.querySelector('.explain-figure-value')?.textContent).toBe('22.0%')
    expect(rows(container)).toEqual(['Effective: 15.0%'])
  })

  it('announces the figure block politely, so a ‹ › step is heard', () => {
    const { container } = render(<SelectionDetail selection={point} chartTitle="Wealth" />)
    const figure = container.querySelector('.explain-figure')
    expect(figure?.getAttribute('aria-live')).toBe('polite')
    expect(figure?.getAttribute('aria-atomic')).toBe('true')
  })

  // Review P2-1: a step announces WHAT it landed on, not a bare figure — the element's name opens the
  // region, for the ear only (the dialog's title already shows it).
  it('names its element first in the live region, for the ear only', () => {
    const { container, rerender } = render(<SelectionDetail selection={point} chartTitle="Wealth" />)
    const figure = container.querySelector('.explain-figure')!
    expect(figure.firstElementChild?.className).toBe('visually-hidden')
    expect(figure.textContent).toBe('Aug: $130.00Value')
    // A share without a figure of its own is named too.
    rerender(<SelectionDetail selection={{ kind: 'point', id: 'pie::0:Rent', label: 'Rent', values: [{ label: 'Rent', value: 5 }], explain: { share: { value: 0.5, of: 'the month' } } }} chartTitle="Month" />)
    expect(container.querySelector('.explain-figure')?.textContent).toBe('Rent: 50.0% of the month')
  })

  it('keeps a row selection — CSV cells, no units — as the plain receipt list with no figure', () => {
    const row: ChartSelection = { kind: 'point', id: 'spending:row:0', label: '2026-08', index: 0, values: [{ label: 'Month', value: '2026-08' }, { label: 'Income', value: null }, { label: 'Saved', value: 0 }] }
    const { container } = render(<SelectionDetail selection={row} chartTitle="Spending" />)
    expect(container.querySelector('.explain-figure')).toBeNull()
    expect(rows(container)).toEqual(['Month: 2026-08', 'Income: Unavailable', 'Saved: 0'])
  })

  it('reads the share in one line at one decimal, and draws no empty list under a lone figure', () => {
    const slice: ChartSelection = { kind: 'point', id: 'pie::1:Food', label: 'Food', values: [{ label: 'Food', value: 100, unit: 'USD' }], explain: { share: { value: 0.235, of: 'Gross pay' } } }
    const { container } = render(<SelectionDetail selection={slice} chartTitle="Month" />)
    expect(container.querySelector('.explain-share')?.textContent).toBe('23.5% of Gross pay')
    expect(container.querySelector('.metric-receipt-list')).toBeNull()
  })

  it("prints a pie's seated share exactly as its tooltip does", () => {
    // echarts seats a slice at 23.05 and its tooltip prints 23.05.toFixed(1); the adapter carries
    // that seat as 0.2305, which must print the same tenth.
    const slice: ChartSelection = { kind: 'point', id: 'pie::0:Rent', label: 'Rent', values: [{ label: 'Rent', value: 23046, unit: 'USD' }], explain: { share: { value: 23.05 / 100, of: 'the total' } } }
    const { container } = render(<SelectionDetail selection={slice} chartTitle="Month" />)
    expect(container.querySelector('.explain-share')?.textContent).toBe(`${(23.05).toFixed(1)}% of the total`)
  })

  it("heads the chart's own hint 'About this chart', and an element's text not at all", () => {
    const chartAbout: ChartSelection = { ...point, explain: { about: 'Market value against what you paid.', aboutScope: 'chart' } }
    const { container, rerender } = render(<SelectionDetail selection={chartAbout} chartTitle="Wealth" />)
    expect(screen.getByRole('heading', { name: 'About this chart' })).toBeTruthy()
    expect(container.querySelector('.explain-about')?.textContent).toBe('Market value against what you paid.')
    rerender(<SelectionDetail selection={{ ...point, explain: { about: 'The whole check before anything comes out.', aboutScope: 'element' } }} chartTitle="Wealth" />)
    expect(screen.queryByRole('heading', { name: 'About this chart' })).toBeNull()
    expect(container.querySelector('.explain-about')?.textContent).toBe('The whole check before anything comes out.')
  })

  it("tables a node's flows — Comes from and Goes to — with each amount in the figure's unit and its share", () => {
    const node: ChartSelection = {
      kind: 'point', id: 'paycheck::1:Taxable', label: 'Taxable', values: [{ label: 'Taxable', value: 3000, unit: 'USD' }],
      explain: { flows: {
        incoming: [{ label: 'Gross', value: 3000, share: 1 }],
        outgoing: [{ label: 'Net pay', value: 2060, share: 2060 / 3000 }, { label: 'Withholding', value: 940, share: 940 / 3000 }, { label: 'Nothing', value: 0, share: null }],
      } },
    }
    render(<SelectionDetail selection={node} chartTitle="Where each check goes" />)
    expect(table('Comes from')).toEqual([['Comes from', 'Amount', 'Share'], ['Gross', '$3,000.00', '100.0%']])
    expect(table('Goes to')).toEqual([
      ['Goes to', 'Amount', 'Share'],
      ['Net pay', '$2,060.00', '68.7%'], ['Withholding', '$940.00', '31.3%'], ['Nothing', '$0.00', '—'],
    ])
  })

  it('leaves out a side with no links', () => {
    const source: ChartSelection = { kind: 'point', id: 'p::0:Gross', label: 'Gross', values: [{ label: 'Gross', value: 4000, unit: 'USD' }], explain: { flows: { incoming: [], outgoing: [{ label: 'Taxable', value: 4000, share: 1 }] } } }
    render(<SelectionDetail selection={source} chartTitle="Where each check goes" />)
    expect(screen.queryByRole('table', { name: 'Comes from' })).toBeNull()
    expect(screen.getByRole('table', { name: 'Goes to' })).toBeTruthy()
  })

  it('shows a link as its From and To ends: each end’s total and this flow’s share of it', () => {
    const link: ChartSelection = {
      kind: 'flow', id: 'p:flow:Gross:Taxable', label: 'Gross → Taxable', sourceId: 'Gross', targetId: 'Taxable', values: [{ label: 'Flow', value: 3000, unit: 'USD' }],
      explain: { share: { value: 0.75, of: 'Gross' }, flows: { incoming: [{ label: 'Gross', value: 4000, share: 0.75 }], outgoing: [{ label: 'Taxable', value: 3000, share: 1 }] } },
    }
    const { container } = render(<SelectionDetail selection={link} chartTitle="Where each check goes" />)
    expect(container.querySelector('.explain-share')?.textContent).toBe('75.0% of Gross')
    expect(table('Connects')).toEqual([['Connects', 'Total', 'This flow'], ['From Gross', '$4,000.00', '75.0%'], ['To Taxable', '$3,000.00', '100.0%']])
    expect(screen.queryByRole('table', { name: 'Comes from' })).toBeNull()
  })

  it('lists the notes under their own heading', () => {
    const noted: ChartSelection = { ...point, explain: { notes: ['Estimated from the entered months.', 'Entering them replaces the estimate.'] } }
    const { container } = render(<SelectionDetail selection={noted} chartTitle="Wealth" />)
    expect(screen.getByRole('heading', { name: 'Notes' })).toBeTruthy()
    expect(Array.from(container.querySelectorAll('.explain-notes li')).map((li) => li.textContent)).toEqual(['Estimated from the entered months.', 'Entering them replaces the estimate.'])
  })

  it('orders the parts figure, About, values, flows, notes, then the actions', () => {
    const full: ChartSelection = {
      ...point,
      explain: { share: { value: 0.5, of: 'the total' }, about: 'What the element is.', aboutScope: 'element', flows: { incoming: [{ label: 'In', value: 1, share: 1 }], outgoing: [] }, notes: ['A note.'] },
    }
    const { container } = render(<SelectionDetail selection={full} chartTitle="Wealth" />)
    const order = Array.from(container.querySelector('article')!.children).map((child) => child.className || child.tagName.toLowerCase())
    expect(order).toEqual(['explain-figure', 'explain-about', 'metric-receipt-list', 'explain-flow-table', 'explain-notes', 'selection-detail-actions'])
  })

  it('keeps the actions: the source link, Explain selection, and Clear selection when it can clear', () => {
    const asked = vi.fn()
    const off = onExplainSelection(asked)
    const onClear = vi.fn()
    const { rerender } = render(<SelectionDetail selection={{ ...point, source: { href: '/portfolio', label: 'Open holdings' } }} chartTitle="Wealth" onClear={onClear} />)
    expect(screen.getByRole('link', { name: 'Open holdings' }).getAttribute('href')).toBe('/portfolio')
    fireEvent.click(screen.getByRole('button', { name: 'Explain selection' }))
    expect(asked.mock.calls[0][0]).toMatchObject({ chartTitle: 'Wealth', selection: { id: 'wealth::2:Aug' } })
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
    expect(onClear).toHaveBeenCalledOnce()
    rerender(<SelectionDetail selection={point} chartTitle="Wealth" />)
    expect(screen.queryByRole('button', { name: 'Clear selection' })).toBeNull()
    off()
  })

  // Spec §10.5 D20 (review P1-2): Explain selection sends the selection in the shape the assistant and a
  // saved finding have always read — no `explain` block: About, a share, flows and notes stay in the
  // dialog — while its values keep their unit, precision and the signed figure the tooltip shows.
  it("sends the assistant the selection without the dialog's own words, its values as the tooltip printed them", () => {
    const asked = vi.fn()
    const off = onExplainSelection(asked)
    const loss: ChartSelection = {
      kind: 'point', id: 'net-worth-movers:Change:1:Liabilities', label: 'Liabilities', series: 'Change',
      values: [{ label: 'Change', value: -40, unit: 'USD' }, { label: 'Rate', value: 0.22, unit: 'ratio', precision: 1 }],
      explain: { about: 'What moved the month.', aboutScope: 'chart', share: { value: 0.5, of: 'the move' }, notes: ['A note.'], flows: { incoming: [], outgoing: [] } },
    }
    render(<SelectionDetail selection={loss} chartTitle="What moved" />)
    fireEvent.click(screen.getByRole('button', { name: 'Explain selection' }))
    const sent = asked.mock.calls[0][0].selection
    expect(sent).not.toHaveProperty('explain')
    expect(sent).toEqual({
      kind: 'point', id: 'net-worth-movers:Change:1:Liabilities', label: 'Liabilities', series: 'Change',
      values: [{ label: 'Change', value: -40, unit: 'USD' }, { label: 'Rate', value: 0.22, unit: 'ratio', precision: 1 }],
    })
    // The dialog keeps every word of it.
    expect(screen.getByText('What moved the month.')).toBeTruthy()
    expect(screen.getByText('A note.')).toBeTruthy()
    off()
  })
})
