import { StrictMode, useState } from 'react'
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EChartsOption } from '../charts/echarts'
import type { DetailPanelRequest } from './details/DetailPanelProvider'
import type { EChartsInstance } from './EChart'
import { hintLabel } from './InfoHint'

// What the mock chart sends on a click: element 1 of series 0 unless a test says otherwise.
const CLICK = { dataIndex: 1, seriesIndex: 0 }
const click = vi.hoisted(() => ({ params: {} as Record<string, unknown> }))
// Every request the card hands the detail panel, to read what it asked for (the dialog's size).
const requests = vi.hoisted(() => [] as DetailPanelRequest[])
// How often the card works out a ‹ › neighbour (review P2 minor 3): the real function, counted.
const stepped = vi.hoisted(() => ({ calls: 0 }))
vi.mock('../charts/selection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../charts/selection')>()
  return {
    ...actual,
    stepFromOption: (...args: Parameters<typeof actual.stepFromOption>) => {
      stepped.calls += 1
      return actual.stepFromOption(...args)
    },
  }
})

// The props the card last handed EChart: the readout tests drive its engine-side outlets through them.
const echartProps = vi.hoisted(() => ({ current: {} as Record<string, unknown> }))
// The engine never draws in jsdom: the page tests' mock shape, so this file pins the CARD.
vi.mock('./EChart', async () => {
  const { createElement } = await import('react')
  return {
    default: (props: { ariaLabel?: string; animateEntrance?: boolean; group?: string; height?: number | 'fill'; onClick?: (params: Record<string, unknown>) => void; onDataZoom?: (window: { startValue: number; endValue: number }) => void; onWidth?: (width: number) => void }) => {
      echartProps.current = props
      const { ariaLabel, animateEntrance = true, group, height, onClick, onDataZoom, onWidth } = props
      return createElement('div', { 'data-testid': 'echart', 'aria-label': ariaLabel, 'data-animate': String(animateEntrance), 'data-group': group ?? '', 'data-height': String(height), style: { height }, onClick: () => onClick?.({ ...click.params }), onDoubleClick: () => onDataZoom?.({ startValue: 1, endValue: 2 }), onContextMenu: () => onWidth?.(640) })
    },
  }
})
// The real provider, its `open` recorded. One wrapper per real `open`, so the card's effect deps stay stable.
vi.mock('./details/DetailPanelProvider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./details/DetailPanelProvider')>()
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
vi.mock('../utils/download', () => ({ toCsv: vi.fn(() => 'CSV'), downloadDataUrl: vi.fn(), downloadText: vi.fn() }))
// The anchoring loop is holdPosition's own unit; here only WHAT the card asks it to hold matters.
// The reader's-input clock stays real: pressing things is how these tests say who changed what.
vi.mock('./shell/holdPosition', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./shell/holdPosition')>()),
  holdPosition: vi.fn(() => () => {}),
}))

import ChartCard from './ChartCard'
import PageFrame from './shell/PageFrame'
import { CHART_CARD_ROWS } from './skeletonMetrics'
import DetailPanelProvider, { useDetailPanel } from './details/DetailPanelProvider'
import SelectionDetail from './details/SelectionDetail'
import { InDialogContext } from './details/inDialog'
import type { ChartSelection } from '../types/metrics'
import { holdPosition } from './shell/holdPosition'
import { LocalSectionVisibility } from './shell/localSectionContext'
import { installRealisticFocus } from '../testing/realisticFocus'
import { grid, monthAxis } from '../charts/grammar'
import { legendFor } from '../charts/legend'
import { READOUT_BAND } from '../charts/readout'
import { axisTooltip } from '../charts/tooltip'

const OPTION = { series: [] } as EChartsOption
const base = { title: 'Net worth', hint: 'What it shows.', ariaLabel: 'Line chart of net worth', empty: 'No snapshots yet.', exportName: 'net-worth' }
beforeEach(() => {
  click.params = { ...CLICK }
  requests.length = 0
  stepped.calls = 0
})
afterEach(cleanup)

describe('ChartCard states', () => {
  it('null + busy → a skeleton block of the card height, and a status line for AT', () => {
    render(<ChartCard {...base} option={null} busy height={280} />)
    const skeleton = document.querySelector('.chart-card-skeleton') as HTMLElement
    expect(skeleton.style.height).toBe('280px')
    expect(screen.getByRole('status').textContent).toBe('Loading…')
    expect(screen.queryByText('No snapshots yet.')).toBeNull()
    expect(screen.queryByRole('group', { name: /Export/ })).toBeNull()
  })
  it('null + error → the error sentence as the empty note', () => {
    render(<ChartCard {...base} option={null} error="Failed to load price history" />)
    expect(screen.getByText('Failed to load price history').className).toBe('empty-note')
  })
  it('null → the required empty sentence, no default prose', () => {
    render(<ChartCard {...base} option={null} />)
    expect(screen.getByText('No snapshots yet.').className).toBe('empty-note')
  })
  it('option → the chart with the house label, the export row, and a dim (not a skeleton) while busy', () => {
    const { rerender } = render(<ChartCard {...base} option={OPTION} height={320} />)
    expect(screen.getByTestId('echart').getAttribute('aria-label')).toBe('Line chart of net worth')
    expect(screen.getByTestId('echart').getAttribute('data-height')).toBe('320')
    expect(screen.getByRole('group', { name: 'Export net-worth' })).toBeTruthy()
    expect(document.querySelector('.loading-dim.is-loading')).toBeNull()
    rerender(<ChartCard {...base} option={OPTION} busy />)
    expect(document.querySelector('.loading-dim.is-loading')).toBeTruthy()
    expect(screen.getByTestId('echart')).toBeTruthy() // the previous render holds
    expect(document.querySelector('.chart-card-skeleton')).toBeNull()
  })
  it('option + error → a card-local advisory above the chart, never the page banner', () => {
    render(<ChartCard {...base} option={OPTION} error="Refetch failed — showing the previous window" />)
    expect(screen.getByRole('status').textContent).toContain('Refetch failed')
    expect(screen.getByTestId('echart')).toBeTruthy()
  })
})

describe('ChartCard chrome', () => {
  it('renders the eyebrow with its hint, controls then actions on the right, zoom hint and footer', () => {
    render(
      <ChartCard {...base} option={OPTION} zoomable span={6}
        controls={<button>Monthly</button>} actions={<button>All months</button>} footer={<p className="drill-hint">Click a bar.</p>} />,
    )
    const section = document.querySelector('section.card.chart-card.span-6') as HTMLElement
    expect(section).toBeTruthy()
    expect(section.querySelector('h2.eyebrow')?.textContent).toBe('Net worth')
    expect(section.querySelector('h2.eyebrow button.info-hint')?.getAttribute('aria-label')).toBe(hintLabel('What it shows.'))
    const controls = section.querySelector('.chart-card-controls') as HTMLElement
    expect(controls.textContent).toBe('MonthlyAll months')
    expect(screen.getByText('ctrl+scroll to zoom · drag to pan')).toBeTruthy()
    expect(screen.getByText('Click a bar.')).toBeTruthy()
  })
  it('reads fromCache from the PageFrame context: cached → no entrance, bare → entrance', () => {
    render(
      <PageFrame title="P" resource={{ status: 'ready', fromCache: true }}>
        <ChartCard {...base} option={OPTION} />
      </PageFrame>,
    )
    expect(screen.getByTestId('echart').getAttribute('data-animate')).toBe('false')
    cleanup()
    render(<ChartCard {...base} option={OPTION} />)
    expect(screen.getByTestId('echart').getAttribute('data-animate')).toBe('true')
  })
  it('passes the group through and offers Table only with a csv, toggling the twin', () => {
    const csv = vi.fn(() => ({ headers: ['Month', 'Net worth'], rows: [['2026-08-01', '1500.00']] }))
    const { rerender } = render(<ChartCard {...base} option={OPTION} group="net-worth" />)
    expect(screen.getByTestId('echart').getAttribute('data-group')).toBe('net-worth')
    expect(screen.queryByRole('button', { name: 'Table' })).toBeNull()
    rerender(<ChartCard {...base} option={OPTION} csv={csv} />)
    expect(screen.queryByRole('table')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Table' }))
    expect(screen.getByRole('table')).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: 'Net worth' })).toBeTruthy()
    expect(screen.getByRole('cell', { name: '1500.00' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Table' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Table' }))
    expect(screen.queryByRole('table')).toBeNull()
  })
  it('renders an optional lede under the header, above the export row and the plot', () => {
    render(<ChartCard {...base} option={OPTION} lede={<>Jul 2026 <b>$170.00</b> → Aug 2026 <b>$230.00</b></>} />)
    const lede = document.querySelector('.chart-lede') as HTMLElement
    expect(lede.textContent).toBe('Jul 2026 $170.00 → Aug 2026 $230.00')
    expect(lede.previousElementSibling?.className).toBe('chart-card-header')
    expect(document.querySelector('.chart-lede + .chart-card-row-export')).toBeTruthy()
  })
  it('renders an aside beside the plot in a two-column body wrapper, and no wrapper at all without one', () => {
    render(<ChartCard {...base} option={OPTION} aside={<ul className="legend-list"><li>Cash</li></ul>} />)
    const section = document.querySelector('section.chart-card') as HTMLElement
    expect(section.classList.contains('chart-card-has-aside')).toBe(true) // the container-query root
    const wrapper = section.querySelector('.chart-card-body.chart-card-with-aside') as HTMLElement
    expect(wrapper).toBeTruthy()
    expect(wrapper.children[0].className).toBe('chart-card-plot')
    expect(wrapper.children[0].querySelector('[data-testid="echart"]')).toBeTruthy()
    expect(wrapper.children[1].className).toBe('chart-card-aside')
    expect(wrapper.children[1].textContent).toBe('Cash')
    // The wrapper sits where the bare plot did: after the export row, before the zoom/table/footer rows.
    expect(wrapper.previousElementSibling?.className).toBe('chart-card-row chart-card-row-export')
    cleanup()
    render(<ChartCard {...base} option={OPTION} />)
    expect(document.querySelector('.chart-card-body')).toBeNull()
    expect(document.querySelector('.chart-card-has-aside')).toBeNull()
  })
  it('draws no lede element at all for the cards that pass none', () => {
    render(<ChartCard {...base} option={OPTION} />)
    expect(document.querySelector('.chart-lede')).toBeNull()
  })
})

describe('ChartCard reserved rows (motion spec §7)', () => {
  const rows = () => Array.from(document.querySelectorAll('.chart-card-row')).map((r) => r.className)
  const full = { ...base, height: 280, zoomable: true, controls: <button>Monthly</button>, footer: <p className="drill-hint">Click a bar.</p> }
  // jsdom lays nothing out, so "did it move?" is asked of what the card DECLARES: an inline height,
  // or a --m-* row whose px value panels.css fixes (Task 1 pins the two together).
  const ROW_PX: Record<string, number> = { 'chart-card-row-export': CHART_CARD_ROWS.exportRow, 'chart-card-row-caption': CHART_CARD_ROWS.caption }
  const reserved = (el: Element): number =>
    parseFloat((el as HTMLElement).style.height || '0') ||
    Array.from(el.classList).map((cls) => ROW_PX[cls]).find((px) => px !== undefined) ||
    Array.from(el.children).reduce((sum, kid) => sum + reserved(kid), 0)
  it('declares the same rows AND the same total height with a skeleton up as loaded (CLS pin)', () => {
    const card = () => document.querySelector('section.chart-card') as HTMLElement
    const { rerender } = render(<ChartCard {...full} option={null} busy />)
    const loading = rows()
    // No zoom row (2026-12-15 calmer chart cards): the caption lies over the plot, so its old row went to the plot.
    expect(loading).toEqual(['chart-card-row chart-card-row-export', 'chart-card-row chart-card-row-caption'])
    expect(document.querySelector('.chart-card-header .chart-card-controls')).toBeTruthy()
    expect((document.querySelector('.chart-card-skeleton') as HTMLElement).style.height).toBe('280px')
    expect(reserved(card())).toBe(280 + CHART_CARD_ROWS.exportRow + CHART_CARD_ROWS.caption)
    rerender(<ChartCard {...full} option={OPTION} />)
    expect(rows()).toEqual(loading) // same rows, same order — only their CONTENTS arrive with the data
    expect(reserved(card())).toBe(280 + CHART_CARD_ROWS.exportRow + CHART_CARD_ROWS.caption)
    expect(document.querySelector('.chart-card-row-export .chart-export')).toBeTruthy()
    expect(document.querySelector('.loading-dim.chart-plot-zoomable > .chart-zoom-hint')).toBeTruthy()
  })
  it('reserves only the rows the card actually declares', () => {
    render(<ChartCard {...base} option={null} busy />) // no zoom, no footer
    expect(rows()).toEqual(['chart-card-row chart-card-row-export'])
  })
})

// 2026-12-15 calmer chart cards: the tools are icons only, the owner's call. Each keeps the name its words
// gave it, wears those words as a tooltip, and shows no text; chartToolsCss.test.ts pins how they look.
describe('ChartCard icon tools', () => {
  const zoomed = { xAxis: { type: 'category', data: ['Jul', 'Aug', 'Sep'] }, series: [{ type: 'line', data: [1, 2, 3] }], dataZoom: [{ type: 'inside', startValue: 0 }] } as EChartsOption
  const csv = () => ({ headers: ['Month', 'Net worth'], rows: [['Aug', '1.00']] })
  const tool = (name: string) => screen.getByRole('button', { name })
  const expectIcon = (button: HTMLElement, tooltip: string) => {
    expect(button.textContent).toBe('')
    expect(button.querySelector('svg[aria-hidden="true"]')).toBeTruthy()
    expect(button.getAttribute('title')).toBe(tooltip)
    expect(button.classList.contains('chart-tool')).toBe(true)
  }

  it('names every tool as before, with no visible text and its words as the tooltip', () => {
    render(<ChartCard {...base} option={zoomed} csv={csv} zoomable />)
    expectIcon(tool('Expand Net worth'), 'Expand')
    expectIcon(tool('Table'), 'Show table')
    expectIcon(tool('Export'), 'Export')
    fireEvent.doubleClick(screen.getByTestId('echart'))
    expectIcon(tool('Reset zoom'), 'Reset zoom')
    fireEvent.click(tool('Table'))
    expect(tool('Table').getAttribute('title')).toBe('Hide table')
    // No word of the old labels is left in the row for a sighted reader to find.
    expect(document.querySelector('.chart-card-utility')?.textContent).toBe('')
  })

  it('holds Reset zoom\'s place first in the row from the start, hidden until there is a zoom to reset', () => {
    render(<ChartCard {...base} option={zoomed} zoomable />)
    const names = () => Array.from(document.querySelectorAll('.chart-card-utility button')).map((b) => b.getAttribute('aria-label'))
    const reset = () => document.querySelector<HTMLElement>('.chart-reset-zoom')!
    const before = names()
    // The place is there before any zoom, so a tight header never re-wraps when the icon appears;
    // hidden this way it takes no focus and has no role to find.
    expect(before[0]).toBe('Reset zoom')
    expect(reset().style.visibility).toBe('hidden')
    expect(screen.queryByRole('button', { name: 'Reset zoom' })).toBeNull()
    fireEvent.doubleClick(screen.getByTestId('echart'))
    expect(names()).toEqual(before)
    expect(reset().style.visibility).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }))
    expect(reset().style.visibility).toBe('hidden')
  })

  it('holds no place for Reset zoom on a card that cannot zoom', () => {
    render(<ChartCard {...base} option={OPTION} />)
    expect(document.querySelector('.chart-reset-zoom')).toBeNull()
  })

  it('wears the same icons expanded: Close is an icon named for the chart', () => {
    render(<ChartCard {...base} option={OPTION} />)
    fireEvent.click(tool('Expand Net worth'))
    expectIcon(tool('Close expanded Net worth'), 'Close expanded chart')
    expectIcon(tool('Export'), 'Export')
  })

  it('inside a dialog, offers the Table toggle as an icon too', () => {
    render(<InDialogContext.Provider value={true}><ChartCard {...base} option={OPTION} csv={csv} /></InDialogContext.Provider>)
    expectIcon(tool('Table'), 'Show table')
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull()
  })
})

// The zoom caption (2026-12-15 calmer chart cards) lies over the plot rather than in a row; panels.css shows it on
// hover or keyboard focus, and on touch until the first zoom, which the card marks on it.
describe('ChartCard zoom hint', () => {
  const zoomed = { xAxis: { type: 'category', data: ['Jul', 'Aug', 'Sep'] }, series: [{ type: 'line', data: [1, 2, 3] }], dataZoom: [{ type: 'inside', startValue: 0 }] } as EChartsOption
  const hint = () => document.querySelector('.chart-zoom-hint') as HTMLElement | null

  it('sits inside the plot frame, not in a row of its own, and only on a zoomable card', () => {
    const { rerender } = render(<ChartCard {...base} option={zoomed} zoomable />)
    expect(hint()?.parentElement?.classList.contains('chart-plot-zoomable')).toBe(true)
    expect(hint()?.parentElement?.querySelector('[data-testid="echart"]')).toBeTruthy()
    expect(document.querySelector('.chart-card-row-zoom')).toBeNull()
    rerender(<ChartCard {...base} option={zoomed} />)
    expect(hint()).toBeNull()
    expect(document.querySelector('.chart-plot-zoomable')).toBeNull()
  })

  it('marks the hint after the first zoom so the touch line goes, and keeps it gone after a reset', () => {
    render(<ChartCard {...base} option={zoomed} zoomable />)
    expect(hint()?.hasAttribute('data-zoomed')).toBe(false)
    fireEvent.doubleClick(screen.getByTestId('echart'))
    expect(hint()?.hasAttribute('data-zoomed')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }))
    expect(hint()?.hasAttribute('data-zoomed')).toBe(true)
  })
})

describe('ChartCard inspection and expansion', () => {
  const history = { xAxis: { type: 'category', data: ['Jul', 'Aug', 'Sep'] }, series: [{ type: 'line', name: 'Net worth', data: [100, 200, 300] }], dataZoom: [{ type: 'inside', startValue: 0 }] } as EChartsOption
  const selection: ChartSelection = { kind: 'period', id: 'aug', period: '2026-08-01', label: 'August', values: [{ label: 'Net worth', value: 200, unit: 'USD' }], source: { href: '/net-worth?month=2026-08', label: 'Open August records' } }
  it('opens a source-backed selection and expands the same live canvas and connection group', () => {
    render(<DetailPanelProvider><ChartCard {...base} option={history} group="wealth" selectionAdapter={() => selection} /></DetailPanelProvider>)
    const canvas = screen.getByTestId('echart')
    fireEvent.click(canvas)
    expect(screen.queryByText(/^Pinned:/)).toBeNull()
    expect(screen.getByRole('link', { name: 'Open August records' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Expand Net worth' }))
    expect(screen.getByTestId('echart')).toBe(canvas)
    expect(screen.queryByRole('dialog', { name: 'August' })).toBeNull()
    expect(canvas.getAttribute('data-group')).toBe('wealth')
    fireEvent.click(screen.getByRole('button', { name: 'Close expanded Net worth' }))
    expect(screen.getByTestId('echart')).toBe(canvas)
    expect(screen.queryByText(/^Pinned:/)).toBeNull()
    expect(screen.queryByRole('dialog', { name: 'August' })).toBeNull()
    fireEvent.click(screen.getByTestId('echart'))
    expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
  })
  // 2026-09-23 spec §C10: a drill docks the detail panel and the page narrows around the chart —
  // the card names ITSELF as the element to hold in place while that happens. Review round 1: only
  // for a selection that changes UNDER a chart already on screen. On arrival — a new page, Back,
  // a section coming into view — the page's own scroll restore must win, so nothing is held.
  // 2026-12-09 dialog surfaces spec §3.1: a chart selection now opens as a centered dialog, which never
  // narrows the page, so no drill holds anything; holding is the dock's alone (DetailPanelProvider.test).
  describe('holding the drilled chart (2026-09-23 spec §C10)', () => {
    // jsdom lays nothing out; the card sits where each test says.
    const place = (top: number, bottom: number) =>
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        return (this.matches('section.chart-card') ? { top, bottom } : { top: 0, bottom: 0 }) as DOMRect
      })
    let width = 0
    beforeEach(() => {
      width = window.innerWidth
      Object.defineProperty(window, 'innerWidth', { value: 1600, configurable: true }) // wide enough to dock
      vi.mocked(holdPosition).mockClear()
    })
    afterEach(() => {
      Object.defineProperty(window, 'innerWidth', { value: width, configurable: true })
      vi.restoreAllMocks()
    })

    it('holds nothing when the reader drills into the chart: its selection opens as a dialog', () => {
      place(120, 560)
      render(<DetailPanelProvider><ChartCard {...base} option={history} selectionAdapter={() => selection} /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
      expect(holdPosition).not.toHaveBeenCalled()
    })

    it('opens a selection it arrived with without holding the page', () => {
      place(120, 560)
      render(<DetailPanelProvider><ChartCard {...base} option={history} selection={selection} /></DetailPanelProvider>)
      expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
      expect(holdPosition).not.toHaveBeenCalled()
    })

    it('holds nothing when the reader changes its selection after it drew — a month-ribbon pick opens a dialog', () => {
      place(120, 560)
      const { rerender } = render(<DetailPanelProvider><ChartCard {...base} option={history} selection={null} /></DetailPanelProvider>)
      fireEvent.pointerDown(document.body) // the ribbon chip, pressed
      rerender(<DetailPanelProvider><ChartCard {...base} option={history} selection={selection} /></DetailPanelProvider>)
      expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
      expect(holdPosition).not.toHaveBeenCalled()
    })

    it('holds nothing for a selection the page lands on its own after the chart drew — Back, a link', () => {
      // /spending?month=… : the chart draws, then the month's figures land, with no input between.
      place(120, 560)
      const { rerender } = render(<DetailPanelProvider><ChartCard {...base} option={history} selection={null} /></DetailPanelProvider>)
      rerender(<DetailPanelProvider><ChartCard {...base} option={history} selection={selection} /></DetailPanelProvider>)
      expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
      expect(holdPosition).not.toHaveBeenCalled()
    })

    it('holds nothing for a selection that arrives with the chart’s first drawing', () => {
      place(120, 560)
      const { rerender } = render(<DetailPanelProvider><ChartCard {...base} option={null} busy selection={null} /></DetailPanelProvider>)
      rerender(<DetailPanelProvider><ChartCard {...base} option={history} selection={selection} /></DetailPanelProvider>)
      expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
      expect(holdPosition).not.toHaveBeenCalled()
    })

    it('holds nothing for a chart scrolled out of view', () => {
      place(-900, -40)
      const { rerender } = render(<DetailPanelProvider><ChartCard {...base} option={history} selection={null} /></DetailPanelProvider>)
      fireEvent.pointerDown(document.body)
      rerender(<DetailPanelProvider><ChartCard {...base} option={history} selection={selection} /></DetailPanelProvider>)
      expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
      expect(holdPosition).not.toHaveBeenCalled()
    })

    // Code review: Expand moves the card into the modal dialog, which closes the docked panel — and
    // the page behind the dialog cannot bring a top-layer card back (1200 → 739, 35 corrections).
    it('holds nothing while the card is expanded — it sits in the modal dialog', () => {
      place(120, 560)
      render(<DetailPanelProvider><ChartCard {...base} option={history} selectionAdapter={() => selection} /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      expect(holdPosition).not.toHaveBeenCalled() // the drill opens a dialog: nothing to hold
      fireEvent.click(screen.getByRole('button', { name: 'Expand Net worth' }))
      expect(screen.queryByRole('dialog', { name: 'August' })).toBeNull() // the dialog let go…
      expect(holdPosition).not.toHaveBeenCalled() // …and nothing was held for it
    })

    it('holds nothing when its section comes into view with a selection', () => {
      place(120, 560)
      const view = (visible: boolean) => (
        <DetailPanelProvider>
          <LocalSectionVisibility.Provider value={visible}>
            <ChartCard {...base} option={history} selection={selection} />
          </LocalSectionVisibility.Provider>
        </DetailPanelProvider>
      )
      const { rerender } = render(view(false))
      fireEvent.pointerDown(document.body) // the section's tab, pressed
      rerender(view(true))
      expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
      expect(holdPosition).not.toHaveBeenCalled()
    })
  })
  // Code review 5: a card whose option depends on its width hears the chart's measurement.
  it("passes the chart's measured width through", () => {
    const onWidth = vi.fn()
    render(<ChartCard {...base} option={OPTION} onWidth={onWidth} />)
    fireEvent.contextMenu(screen.getByTestId('echart'))
    expect(onWidth).toHaveBeenCalledWith(640)
  })
  it('expanded → the chart fills the dialog; collapsed → the card height comes back', () => {
    render(<ChartCard {...base} option={OPTION} height={320} />)
    fireEvent.click(screen.getByRole('button', { name: 'Expand Net worth' }))
    // No `innerHeight - 280` arithmetic (audit A3's 88px void): the dialog's flex column sizes it.
    expect(screen.getByTestId('echart').getAttribute('data-height')).toBe('fill')
    fireEvent.click(screen.getByRole('button', { name: 'Close expanded Net worth' }))
    expect(screen.getByTestId('echart').getAttribute('data-height')).toBe('320')
  })
  it('names the panel after the selection without adding a persistent control to the chart', () => {
    render(<DetailPanelProvider><ChartCard {...base} option={history} selectionAdapter={() => selection} /></DetailPanelProvider>)
    fireEvent.click(screen.getByTestId('echart'))
    expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
    expect(document.querySelector('.dialog-subtitle')?.textContent).toBe('Net worth')
    expect(document.querySelector('.chart-selection-summary')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Show details' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByTestId('echart'))
    expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Details' })).toBeNull()
  })
  it('keeps legacy click handlers until a page supplies its typed selection adapter', () => {
    const legacy = vi.fn()
    render(<ChartCard {...base} option={history} onClick={legacy} />)
    fireEvent.click(screen.getByTestId('echart'))
    expect(legacy).toHaveBeenCalledWith({ dataIndex: 1, seriesIndex: 0 })
    expect(screen.queryByText('Pinned: Aug')).toBeNull()
  })
  it('keeps a dismissed custom selection closed across panel-context updates', () => {
    let renders = 0
    function PageWithDetails() {
      const details = useDetailPanel()
      if (++renders > 12) throw new Error('Selection caused a panel render loop')
      return <><span>{details?.activeId ?? 'No open details'}</span><ChartCard {...base} option={history} selectionAdapter={() => selection} renderSelection={(selected) => <p>Details for {selected.label}</p>} /></>
    }
    render(<DetailPanelProvider><PageWithDetails /></DetailPanelProvider>)
    fireEvent.click(screen.getByTestId('echart'))
    expect(screen.getByText('Details for August')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
    expect(screen.queryByRole('dialog', { name: 'August' })).toBeNull()
    expect(screen.queryByText(/^Pinned:/)).toBeNull()
    expect(screen.getByText('No open details')).toBeTruthy()
  })
  it('shows one chart detail at a time and restores its live content with Back', () => {
    render(<DetailPanelProvider>
      <ChartCard {...base} option={history} selectionAdapter={() => selection} renderSelection={() => <p>First chart details</p>} />
      <ChartCard {...base} title="Second chart" exportName="second-chart" option={history} selectionAdapter={() => selection} renderSelection={() => <p>Second chart details</p>} />
    </DetailPanelProvider>)
    const charts = screen.getAllByTestId('echart')
    fireEvent.click(charts[0])
    expect(screen.getByText('First chart details')).toBeTruthy()
    fireEvent.click(charts[1])
    expect(screen.queryByText('First chart details')).toBeNull()
    expect(screen.getByText('Second chart details')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back to August' }))
    expect(screen.getByText('First chart details')).toBeTruthy()
    expect(screen.queryByText('Second chart details')).toBeNull()
  })
  it('resets a manually narrowed window to the initial range', () => {
    const changed = vi.fn()
    render(<ChartCard {...base} option={history} zoomable onDataZoom={changed} />)
    expect(screen.queryByRole('button', { name: 'Reset zoom' })).toBeNull()
    fireEvent.doubleClick(screen.getByTestId('echart'))
    fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }))
    expect(changed).toHaveBeenLastCalledWith({ startValue: 0, endValue: 2 })
    expect(screen.queryByRole('button', { name: 'Reset zoom' })).toBeNull()
  })
  it('offers the same source action from keyboard-reachable table inspection', () => {
    render(<ChartCard {...base} option={history} csv={() => ({ headers: ['Month', 'Net worth'], rows: [['August', 200]] })} rowSelection={() => selection} />)
    fireEvent.click(screen.getByRole('button', { name: 'Table' }))
    fireEvent.click(screen.getByRole('button', { name: 'Inspect August' }))
    expect(screen.getByRole('article', { name: 'August selected values' })).toBeTruthy()
    expect(screen.getAllByRole('link', { name: 'Open August records' })).toHaveLength(2)
  })
  it('immediately removes a stale owner selection and its panel on scope change', () => {
    const changed = vi.fn()
    const { rerender } = render(<DetailPanelProvider><ChartCard {...base} option={history} selection={selection} onSelectionChange={changed} selectionScopeKey="owner:1" /></DetailPanelProvider>)
    expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
    rerender(<DetailPanelProvider><ChartCard {...base} option={history} selection={selection} onSelectionChange={changed} selectionScopeKey="owner:2" /></DetailPanelProvider>)
    expect(screen.queryByText('Pinned: August')).toBeNull()
    expect(screen.queryByRole('dialog', { name: 'August' })).toBeNull()
    expect(changed).toHaveBeenCalledWith(null)
  })
})

// Contract C5 (2026-09-25 polish spec §3.1): a half-width card always has a partner in its row, so it
// grows its PLOT to the row's height — the configured height is the floor. jsdom lays nothing out;
// what the card declares is what can be pinned here, and chartFillCss.test.ts pins the CSS.
describe('ChartCard fill (spec §3.1, contract C5)', () => {
  const chart = () => screen.getByTestId('echart')
  const card = () => document.querySelector('section.chart-card') as HTMLElement

  it('fills by default at span 6: the chart takes the plot box and the configured height is its floor', () => {
    render(<ChartCard {...base} option={OPTION} span={6} height={260} />)
    expect(chart().getAttribute('data-height')).toBe('fill')
    expect(card().classList.contains('chart-card-fill')).toBe(true)
    expect(card().style.getPropertyValue('--chart-h')).toBe('260px')
  })

  it('keeps a fixed plot at span 12 unless asked, and takes `fill` when it is', () => {
    render(<ChartCard {...base} option={OPTION} height={220} />)
    expect(chart().getAttribute('data-height')).toBe('220')
    expect(card().classList.contains('chart-card-fill')).toBe(false)
    // The configured height is on every card: the Allocation aside caps itself at it (§3.6).
    expect(card().style.getPropertyValue('--chart-h')).toBe('220px')
    cleanup()
    render(<ChartCard {...base} option={OPTION} height={220} fill />)
    expect(chart().getAttribute('data-height')).toBe('fill')
    expect(card().classList.contains('chart-card-fill')).toBe(true)
  })

  it('lets a half-width card opt out', () => {
    render(<ChartCard {...base} option={OPTION} span={6} height={300} fill={false} />)
    expect(chart().getAttribute('data-height')).toBe('300')
    expect(card().classList.contains('chart-card-fill')).toBe(false)
  })

  it('never fills a card with an aside — its plot sits inside the aside wrapper, which does not grow', () => {
    render(<ChartCard {...base} option={OPTION} span={6} height={240} aside={<p>Legend</p>} />)
    expect(chart().getAttribute('data-height')).toBe('240')
    expect(card().classList.contains('chart-card-fill')).toBe(false)
  })

  it('keeps the skeleton at the configured height while the data is out — the CSS grows it with the row', () => {
    render(<ChartCard {...base} option={null} busy span={6} height={300} />)
    expect((document.querySelector('.chart-card-skeleton') as HTMLElement).style.height).toBe('300px')
    expect(card().classList.contains('chart-card-fill')).toBe(true)
  })
})

// Spending › Trends (spec §3.1): the card without controls reserves the controls row, so its plot
// starts on the same line as its partner's, whose header carries a Segmented.
describe('ChartCard reserveControls (spec §3.1)', () => {
  it('reserves an empty controls row in a header with nothing to put there', () => {
    render(<ChartCard {...base} option={OPTION} reserveControls />)
    const controls = document.querySelector('.chart-card-header .chart-card-controls') as HTMLElement
    expect(controls).toBeTruthy()
    expect(controls.childElementCount).toBe(0)
  })

  it('draws no controls row by default', () => {
    render(<ChartCard {...base} option={OPTION} />)
    expect(document.querySelector('.chart-card-controls')).toBeNull()
  })
})

// 2026-09-25 polish spec §5.5 (MOTION-11): "Table" opened the twin below the fold — 21px of it on
// Net worth, none on Taxes — and the click looked like it did nothing. jsdom has no scrollIntoView,
// so the prototype is stubbed (GuideCard.test's idiom).
describe('ChartCard Table reveal (spec §5.5)', () => {
  const csv = () => ({ headers: ['Month', 'Net worth'], rows: [['2026-08-01', '1500.00']] })
  const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
  let scrollIntoView: ReturnType<typeof vi.fn>
  beforeEach(() => {
    scrollIntoView = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', { value: scrollIntoView, configurable: true, writable: true })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    if (original) Object.defineProperty(Element.prototype, 'scrollIntoView', original)
    else Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  })

  it('brings the opened twin into view — nearest, smoothly — and does nothing on close', () => {
    render(<ChartCard {...base} option={OPTION} csv={csv} />)
    fireEvent.click(screen.getByRole('button', { name: 'Table' }))
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' })
    expect(scrollIntoView.mock.instances[0]).toBe(document.querySelector('.chart-table'))
    fireEvent.click(screen.getByRole('button', { name: 'Table' }))
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
  })

  it('lands at once for a reader who asked for less motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    render(<ChartCard {...base} option={OPTION} csv={csv} />)
    fireEvent.click(screen.getByRole('button', { name: 'Table' }))
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'instant' })
  })

  it('does not scroll again when the card re-renders with the twin open', () => {
    const { rerender } = render(<ChartCard {...base} option={OPTION} csv={csv} />)
    fireEvent.click(screen.getByRole('button', { name: 'Table' }))
    rerender(<ChartCard {...base} option={{ series: [] } as EChartsOption} csv={csv} />)
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
  })
})

// The explain dialog (2026-12-09 dialog surfaces spec §3.4, amended by §10.2 after the review).
describe('ChartCard explain dialog (spec §3.4, §10.2)', () => {
  const HISTORY = { xAxis: { type: 'category', data: ['Jul', 'Aug', 'Sep'] }, series: [{ type: 'line', name: 'Net worth', data: [100, 200, 300] }], dataZoom: [{ type: 'inside', startValue: 0 }] } as EChartsOption
  const USD = { unit: 'USD' } as const
  const august: ChartSelection = { kind: 'period', id: 'aug', period: '2026-08-01', label: 'August', values: [{ label: 'Net worth', value: 200, unit: 'USD' }] }
  const figure = (root: ParentNode = document) => root.querySelector('.explain-figure-value')?.textContent
  const steps = () => screen.queryAllByRole('button', { name: /^(Previous|Next)\b/ })

  it("prints the generic selection in the card's units, the clicked series as the figure (C3, C4)", () => {
    const two = { xAxis: { type: 'category', data: ['Jul', 'Aug', 'Sep'] }, series: [
      { type: 'line', name: 'Net worth', data: [100, 200, 300] },
      { type: 'line', name: 'Invested share', data: [0.1, 0.25, 0.3] },
    ] } as EChartsOption
    click.params = { dataIndex: 1, seriesIndex: 1 }
    render(<DetailPanelProvider><ChartCard {...base} option={two} selectionUnit={{ 'Invested share': { unit: 'ratio', precision: 1 }, default: USD }} /></DetailPanelProvider>)
    fireEvent.click(screen.getByTestId('echart'))
    const panel = screen.getByRole('dialog', { name: 'Aug' })
    expect(figure(panel)).toBe('25.0%')
    expect(panel.querySelector('.explain-figure-label')?.textContent).toBe('Invested share')
    expect(Array.from(panel.querySelectorAll('.metric-receipt-list > div')).map((row) => row.textContent)).toEqual(['Net worth$200.00'])
  })

  it("reads a pie slice's share from the click, of the whole the card names (I12)", () => {
    const pie = { series: [{ type: 'pie', name: 'Tax', data: [{ name: 'Federal', value: 700 }, { name: 'State', value: 300 }] }] } as EChartsOption
    click.params = { ...CLICK, percent: 30 }
    render(<DetailPanelProvider><ChartCard {...base} option={pie} selectionUnit={USD} shareOf="tax" /></DetailPanelProvider>)
    fireEvent.click(screen.getByTestId('echart'))
    const panel = screen.getByRole('dialog', { name: 'State' })
    expect(figure(panel)).toBe('$300.00')
    expect(panel.querySelector('.explain-share')?.textContent).toBe('30.0% of tax')
  })

  it("explains a selection with the card's hint under About this chart, unless the element has words of its own", () => {
    render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionUnit={USD} /></DetailPanelProvider>)
    fireEvent.click(screen.getByTestId('echart'))
    let panel = screen.getByRole('dialog', { name: 'Aug' })
    expect(within(panel).getByRole('heading', { name: 'About this chart' })).toBeTruthy()
    expect(panel.querySelector('.explain-about')?.textContent).toBe('What it shows.')
    cleanup()
    const described: ChartSelection = { ...august, explain: { about: 'The balance on the first of the month.', aboutScope: 'element' } }
    render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionAdapter={() => described} /></DetailPanelProvider>)
    fireEvent.click(screen.getByTestId('echart'))
    panel = screen.getByRole('dialog', { name: 'August' })
    expect(within(panel).queryByRole('heading', { name: 'About this chart' })).toBeNull()
    expect(panel.querySelector('.explain-about')?.textContent).toBe('The balance on the first of the month.')
  })

  it("hands a custom renderSelection the chart's About too", () => {
    render(<ChartCard {...base} option={HISTORY} selectionAdapter={() => august} renderSelection={(selected) => <p className="custom-about">{selected.explain?.about}</p>} />)
    fireEvent.click(screen.getByTestId('echart'))
    expect(document.querySelector('.custom-about')?.textContent).toBe('What it shows.')
  })

  it('opens every explain dialog at size m — a click, a repeat click, a selection the page sets', () => {
    const { rerender } = render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} /></DetailPanelProvider>)
    fireEvent.click(screen.getByTestId('echart'))
    fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
    fireEvent.click(screen.getByTestId('echart'))
    fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
    rerender(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selection={august} /></DetailPanelProvider>)
    expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
    expect(requests.length).toBeGreaterThanOrEqual(3)
    expect(requests.map((request) => request.size)).toEqual(requests.map(() => 'm'))
  })

  // 2026-12-09 dialog polish spec §8.1 (D42): the request's accent — the dot lane G draws before the title — is the
  // colour the chart drew the element in: a click's params, or the same params read back from the instance.
  describe('the title dot (D42)', () => {
    const accent = () => requests.at(-1)?.accent
    /** The instance the card reads back from: the colour a click on each element of series 0 would carry. */
    const drawnIn = (colors: string[]) => ({
      current: { getVisual: ({ dataIndex }: { dataIndex: number }) => colors[dataIndex], getModel: () => ({ getSeriesByIndex: () => undefined }) },
    }) as unknown as { current: EChartsInstance | null }

    it("sets the accent from a click's colour, and from the border where the fill is transparent — a loss bar", () => {
      click.params = { ...CLICK, color: '#3b82c4' }
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionUnit={USD} /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      expect(screen.getByRole('dialog', { name: 'Aug' })).toBeTruthy()
      expect(accent()).toBe('#3b82c4')
      fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
      click.params = { ...CLICK, color: 'transparent', borderColor: '#e15759' }
      fireEvent.click(screen.getByTestId('echart'))
      expect(accent()).toBe('#e15759')
    })

    it('draws no dot for a colour that is no plain colour, or a sankey link', () => {
      click.params = { ...CLICK, color: { type: 'linear', colorStops: [] } }
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionUnit={USD} /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      expect(requests.at(-1)).toHaveProperty('accent', undefined)
      cleanup()
      const flow = { series: [{ type: 'sankey', name: 'Money flow', data: [{ name: 'Pay' }, { name: 'Savings' }], links: [{ source: 'Pay', target: 'Savings', value: 900 }] }] } as EChartsOption
      click.params = { seriesIndex: 0, dataIndex: 0, dataType: 'edge', color: '#3b82c4' }
      render(<DetailPanelProvider><ChartCard {...base} option={flow} selectionUnit={USD} /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      expect(screen.getByRole('dialog', { name: 'Pay → Savings' })).toBeTruthy()
      expect(requests.at(-1)).toHaveProperty('accent', undefined)
    })

    it("leaves a page adapter's selection to say its own colour, and a Table row without one", () => {
      click.params = { ...CLICK, color: '#3b82c4' }
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionAdapter={() => august} /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
      expect(requests.at(-1)).toHaveProperty('accent', undefined)
      cleanup()
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionAdapter={() => ({ ...august, color: '#59a14f' })} /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      expect(accent()).toBe('#59a14f')
      cleanup()
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionUnit={USD} csv={() => ({ headers: ['Month', 'Net worth'], rows: [['Aug', 200]] })} /></DetailPanelProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Table' }))
      fireEvent.click(screen.getByRole('button', { name: 'Inspect Aug' }))
      expect(screen.getByRole('dialog', { name: 'Aug' })).toBeTruthy()
      expect(requests.at(-1)).toHaveProperty('accent', undefined)
    })

    it("dots a step in its neighbour's colour, read back from the chart — and none when the chart cannot say", () => {
      click.params = { ...CLICK, color: '#3b82c4' }
      const instance = drawnIn(['#76b7b2', '#3b82c4', '#f28e2b'])
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionUnit={USD} instanceRef={instance} /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      fireEvent.click(screen.getByRole('button', { name: 'Next: Sep' }))
      expect(screen.getByRole('dialog', { name: 'Sep' })).toBeTruthy()
      expect(accent()).toBe('#f28e2b')
      // Mid-rebuild after a theme change: the read-back fails, and the last dot goes with the selection it was for.
      instance.current = { getVisual: () => { throw new TypeError('disposed') } } as unknown as EChartsInstance
      fireEvent.click(screen.getByRole('button', { name: 'Previous: Aug' }))
      expect(screen.getByRole('dialog', { name: 'Aug' })).toBeTruthy()
      expect(requests.at(-1)).toHaveProperty('accent', undefined)
    })

    it('uses the new theme colour on a second click after closing', () => {
      click.params = { ...CLICK, color: '#3b82c4' }
      const instance = drawnIn(['#76b7b2', '#3b82c4', '#f28e2b'])
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionUnit={USD} instanceRef={instance} /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
      instance.current = drawnIn(['#76b7b2', '#2f6fa8', '#f28e2b']).current // the light theme's twin
      click.params = { ...CLICK, color: '#2f6fa8' }
      fireEvent.click(screen.getByTestId('echart'))
      expect(screen.getByRole('dialog', { name: 'Aug' })).toBeTruthy()
      expect(accent()).toBe('#2f6fa8')
    })
  })

  describe('the way back (review M16)', () => {
    // Under browser focus rules (final review M5): plain jsdom would accept a focus into the inert page.
    let restoreFocusRules: () => void
    beforeEach(() => { restoreFocusRules = installRealisticFocus() })
    afterEach(() => restoreFocusRules())

    it('returns focus to the chart heading after closing details from a canvas click', () => {
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} /></DetailPanelProvider>)
      expect(document.activeElement).toBe(document.body)
      fireEvent.click(screen.getByTestId('echart'))
      fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
      const heading = screen.getByRole('heading', { name: 'Net worth' })
      expect(document.activeElement).toBe(heading)
      heading.blur()
      fireEvent.click(screen.getByTestId('echart'))
      fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
      expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Net worth' }))
    })

    it('keeps the focused control as the way back when the reader opened it from one', () => {
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} csv={() => ({ headers: ['Month', 'Net worth'], rows: [['Aug', 200]] })} /></DetailPanelProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Table' }))
      const inspect = screen.getByRole('button', { name: 'Inspect Aug' })
      inspect.focus()
      fireEvent.click(inspect)
      fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
      expect(document.activeElement).toBe(inspect)
    })

    // Review P1-1: in a browser a press on the canvas focuses the nearest focusable ancestor — the
    // shell's <main tabIndex={-1}> — so the caret is not "lost" and the dialog handed it back to <main>.
    // A canvas click returns focus to the chart heading.
    describe('in a browser, where a press on the canvas focuses <main>', () => {
      const inMain = (card: ReactNode) => <DetailPanelProvider><main id="main" tabIndex={-1}>{card}</main></DetailPanelProvider>
      const pressCanvas = () => {
        document.getElementById('main')!.focus() // what the mousedown does
        fireEvent.click(screen.getByTestId('echart'))
      }

      it('returns to the chart heading from the generic adapter and from a page adapter alike', () => {
        render(inMain(<ChartCard {...base} option={HISTORY} selectionUnit={USD} />))
        pressCanvas()
        expect(document.activeElement).not.toBe(document.getElementById('main'))
        fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
        expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Net worth' }))
        pressCanvas()
        fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
        expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Net worth' }))
        cleanup()
        render(inMain(<ChartCard {...base} option={HISTORY} selectionAdapter={() => august} />))
        pressCanvas()
        fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
        expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Net worth' }))
      })

      // Review minor 1: a selection the page sets (a ?month= on arrival) still opens its dialog, as the
      // panel always did, and focus returns to the chart heading.
      it('names the chart heading as the way back for a selection the page sets', () => {
        render(inMain(<ChartCard {...base} option={HISTORY} selection={august} />))
        expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
        fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
        expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Net worth' }))
      })

      it('keeps the row the reader pressed as the way back for a Table twin pin', () => {
        render(inMain(<ChartCard {...base} option={HISTORY} csv={() => ({ headers: ['Month', 'Net worth'], rows: [['Aug', 200]] })} />))
        fireEvent.click(screen.getByRole('button', { name: 'Table' }))
        const inspect = screen.getByRole('button', { name: 'Inspect Aug' })
        inspect.focus()
        fireEvent.click(inspect)
        fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
        expect(document.activeElement).toBe(inspect)
      })
    })
  })

  describe('inside a dialog (C6, I17, I11)', () => {
    it('inspects inline: no second dialog, no Show details, no Expand, no Export — the Table twin stays', () => {
      render(<DetailPanelProvider><InDialogContext.Provider value={true}>
        <ChartCard {...base} option={HISTORY} selectionUnit={USD} csv={() => ({ headers: ['Month', 'Net worth'], rows: [['Aug', 200]] })} />
      </InDialogContext.Provider></DetailPanelProvider>)
      expect(screen.queryByRole('button', { name: 'Expand Net worth' })).toBeNull()
      expect(screen.queryByRole('group', { name: 'Export net-worth' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Export' })).toBeNull()
      expect(screen.getByRole('button', { name: 'Table' }).getAttribute('aria-pressed')).toBe('false')
      fireEvent.click(screen.getByTestId('echart'))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(requests).toEqual([])
      expect(screen.queryByText(/^Pinned:/)).toBeNull()
      expect(figure(document.querySelector('.chart-inline-selection') as HTMLElement)).toBe('$200.00')
      expect(screen.queryByRole('button', { name: 'Show details' })).toBeNull()
      expect(steps()).toEqual([]) // no ‹ › on an inline selection (M10)
    })

    it('shows a slice of a donut nested in an open explain dialog inline, and the stack stays at one', () => {
      const pie = { series: [{ type: 'pie', name: 'Categories', data: [{ name: 'Rent', value: 1200 }, { name: 'Food', value: 400 }] }] } as EChartsOption
      render(<DetailPanelProvider>
        <ChartCard {...base} option={HISTORY} selectionUnit={USD} renderSelection={(selected) => <>
          <SelectionDetail selection={selected} chartTitle="Net worth" />
          <ChartCard title="August breakdown" hint="The month's categories." ariaLabel="Donut chart of August categories" option={pie}
            empty="Nothing to draw." exportName="breakdown-aug" selectionUnit={USD} shareOf="the month" />
        </>} />
      </DetailPanelProvider>)
      fireEvent.click(screen.getByLabelText('Line chart of net worth'))
      const panel = screen.getByRole('dialog', { name: 'Aug' })
      expect(within(panel).queryByRole('button', { name: 'Expand August breakdown' })).toBeNull()
      expect(within(panel).queryByRole('group', { name: 'Export breakdown-aug' })).toBeNull()
      fireEvent.click(within(panel).getByLabelText('Donut chart of August categories'))
      expect(screen.getAllByRole('dialog')).toHaveLength(1)
      expect(screen.getByRole('dialog', { name: 'Aug' })).toBe(panel)
      expect(within(panel).queryByRole('button', { name: /^Back to/ })).toBeNull()
      expect(within(panel).queryByText(/^Pinned:/)).toBeNull()
      const inline = panel.querySelector('.chart-inline-selection') as HTMLElement
      expect(figure(inline)).toBe('$400.00')
      expect(inline.querySelector('.explain-share')?.textContent).toBe('25.0% of the month')
      expect(within(panel).queryByRole('button', { name: 'Show details' })).toBeNull()
    })
  })

  describe('previous and next (spec §3.4, review M10)', () => {
    it('names the neighbours in the dialog header and steps to them and updates the page', () => {
      const changed = vi.fn()
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionUnit={USD} onSelectionChange={changed} /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      const panel = screen.getByRole('dialog', { name: 'Aug' })
      expect(within(panel).getByRole('button', { name: 'Previous: Jul' })).toBeTruthy()
      fireEvent.click(within(panel).getByRole('button', { name: 'Next: Sep' }))
      expect(screen.getByRole('dialog', { name: 'Sep' })).toBeTruthy()
      expect(screen.queryByText(/^Pinned:/)).toBeNull()
      expect(figure(screen.getByRole('dialog'))).toBe('$300.00')
      expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ label: 'Sep', index: 2 }))
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Previous: Aug' }))
      expect(screen.getByRole('dialog', { name: 'Aug' })).toBeTruthy()
      expect(screen.queryByText(/^Pinned:/)).toBeNull()
    })

    // Review P2-1: the polite region a step changes says what it landed on, not a bare figure.
    it("announces the neighbour's name with its figure after a step", () => {
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionUnit={USD} /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      fireEvent.click(screen.getByRole('button', { name: 'Next: Sep' }))
      const region = screen.getByRole('dialog', { name: 'Sep' }).querySelector('[aria-live="polite"]')
      expect(region?.textContent).toContain('Sep: ')
      expect(region?.textContent).toContain('$300.00')
    })

    // Review P2 minor 2: the header gets the ‹ › pair only while there is something to step — no empty
    // actions slot (and no gap) for a row pin, a page adapter's pin, or a chart of one point.
    it('puts ‹ › in the header only while there is something to step', () => {
      const actionsOf = () => screen.getByRole('dialog').querySelector('.dialog-actions')
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionUnit={USD} csv={() => ({ headers: ['Month', 'Net worth'], rows: [['Aug', 200]] })} /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      expect(within(actionsOf() as HTMLElement).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Previous: Jul', 'Next: Sep'])
      fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
      fireEvent.click(screen.getByRole('button', { name: 'Table' }))
      fireEvent.click(screen.getByRole('button', { name: 'Inspect Aug' }))
      expect(screen.getByRole('dialog', { name: 'Aug' })).toBeTruthy()
      expect(actionsOf()).toBeNull()
      cleanup()
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionAdapter={() => august} /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      expect(actionsOf()).toBeNull()
      cleanup()
      const lone = { xAxis: { type: 'category', data: ['Aug'] }, series: [{ type: 'line', name: 'Net worth', data: [200] }] } as EChartsOption
      click.params = { dataIndex: 0, seriesIndex: 0 }
      render(<DetailPanelProvider><ChartCard {...base} option={lone} selectionUnit={USD} /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      expect(screen.getByRole('dialog', { name: 'Aug' })).toBeTruthy()
      expect(actionsOf()).toBeNull()
    })

    // Review P2 minor 3: a closed dialog works out no neighbours and holds no key listener.
    it('works out its neighbours and listens for the arrow keys only while its dialog is open', () => {
      const added = vi.spyOn(document, 'addEventListener')
      const removed = vi.spyOn(document, 'removeEventListener')
      const keyListeners = () => {
        const gone = removed.mock.calls.filter(([type]) => type === 'keydown').map(([, listener]) => listener)
        return added.mock.calls.filter(([type, listener]) => type === 'keydown' && !gone.includes(listener)).length
      }
      try {
        const { rerender } = render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionUnit={USD} /></DetailPanelProvider>)
        const idle = keyListeners()
        fireEvent.click(screen.getByTestId('echart'))
        expect(stepped.calls).toBeGreaterThan(0)
        expect(keyListeners()).toBe(idle + 1)
        fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
        expect(screen.queryByText(/^Pinned:/)).toBeNull()
        expect(keyListeners()).toBe(idle)
        stepped.calls = 0
        rerender(<DetailPanelProvider><ChartCard {...base} height={300} option={HISTORY} selectionUnit={USD} /></DetailPanelProvider>)
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(stepped.calls).toBe(0)
      } finally {
        added.mockRestore()
        removed.mockRestore()
      }
    })

    it('is quiet at either end: aria-disabled, named without a neighbour, and a press does nothing', () => {
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionUnit={USD} /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      fireEvent.click(screen.getByRole('button', { name: 'Next: Sep' }))
      const next = screen.getByRole('button', { name: 'Next' })
      expect(next.getAttribute('aria-disabled')).toBe('true')
      expect((next as HTMLButtonElement).disabled).toBe(false)
      fireEvent.click(next)
      expect(screen.getByRole('dialog', { name: 'Sep' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Previous: Aug' }).getAttribute('aria-disabled')).toBeNull()
    })

    it('steps with ArrowLeft and ArrowRight on the dialog itself or its ‹ › — never from a field, never with a modifier', () => {
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionUnit={USD} renderSelection={(selected) => <>
        <SelectionDetail selection={selected} chartTitle="Net worth" />
        <input aria-label="Note" />
      </>} /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      const panel = screen.getByRole('dialog', { name: 'Aug' })
      fireEvent.keyDown(panel, { key: 'ArrowRight' })
      expect(screen.getByRole('dialog', { name: 'Sep' })).toBeTruthy()
      fireEvent.keyDown(panel, { key: 'ArrowLeft', altKey: true })
      fireEvent.keyDown(panel, { key: 'ArrowLeft', shiftKey: true })
      fireEvent.keyDown(within(panel).getByRole('textbox', { name: 'Note' }), { key: 'ArrowLeft' })
      expect(screen.getByRole('dialog', { name: 'Sep' })).toBeTruthy()
      fireEvent.keyDown(screen.getByRole('button', { name: 'Previous: Aug' }), { key: 'ArrowLeft' })
      expect(screen.getByRole('dialog', { name: 'Aug' })).toBeTruthy()
      fireEvent.keyDown(document.body, { key: 'ArrowLeft' }) // the page behind: not this dialog's key
      expect(screen.getByRole('dialog', { name: 'Aug' })).toBeTruthy()
      fireEvent.keyDown(panel, { key: 'ArrowLeft' })
      expect(screen.getByRole('dialog', { name: 'Jul' })).toBeTruthy()
    })

    it('never steps outside the zoomed window — the preset one, or the one the reader zoomed to', () => {
      const zoomed = { ...HISTORY, dataZoom: [{ type: 'inside', startValue: 1 }] } as EChartsOption
      render(<DetailPanelProvider><ChartCard {...base} option={zoomed} selectionUnit={USD} zoomable /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      expect(screen.getByRole('button', { name: 'Previous' }).getAttribute('aria-disabled')).toBe('true')
      expect(screen.getByRole('button', { name: 'Next: Sep' })).toBeTruthy()
      cleanup()
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionUnit={USD} zoomable /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      expect(screen.getByRole('button', { name: 'Previous: Jul' })).toBeTruthy()
      fireEvent.doubleClick(screen.getByTestId('echart')) // the reader zooms to Aug–Sep
      expect(screen.getByRole('button', { name: 'Previous' }).getAttribute('aria-disabled')).toBe('true')
    })

    it('offers no ‹ › for a custom adapter, a table-row pin, or a selection the page set', () => {
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionAdapter={() => august} /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
      expect(steps()).toEqual([])
      cleanup()
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} csv={() => ({ headers: ['Month', 'Net worth'], rows: [['Aug', 200]] })} /></DetailPanelProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Table' }))
      fireEvent.click(screen.getByRole('button', { name: 'Inspect Aug' }))
      expect(screen.getByRole('dialog', { name: 'Aug' })).toBeTruthy()
      expect(steps()).toEqual([])
      cleanup()
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selection={august} /></DetailPanelProvider>)
      expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
      expect(steps()).toEqual([])
    })

    it('keeps the panel renders bounded while it steps', () => {
      let renders = 0
      function PageWithDetails() {
        const details = useDetailPanel()
        if (++renders > 40) throw new Error('Stepping caused a panel render loop')
        return <><span>{details?.activeId ?? 'No open details'}</span><ChartCard {...base} option={HISTORY} selectionUnit={USD} /></>
      }
      render(<DetailPanelProvider><PageWithDetails /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      fireEvent.click(screen.getByRole('button', { name: 'Next: Sep' }))
      fireEvent.click(screen.getByRole('button', { name: 'Previous: Aug' }))
      expect(screen.getByRole('dialog', { name: 'Aug' })).toBeTruthy()
    })

    // 2026-12-09 dialog polish spec §3.1 (D44): a step cross-fades the content — the outgoing selection's still copy
    // leaves toward the side it goes by as the new one arrives from the other. jsdom has no Web Animations: stubbed.
    describe('the step motion (dialog polish §3.1, D44)', () => {
      // `shown`: the figure the animated element holds AT THE CALL. The commit is synchronous (flushSync), so the
      // entrance plays on the new selection, never on the old one a beat before React renders the new. (Inside act, a
      // batched commit renders before any assertion after the click, so only the call itself can tell.)
      const played: Array<{ target: Element; keyframes: Keyframe[]; shown: string | undefined; animation: { cancel: () => void; onfinish: (() => void) | null } }> = []
      beforeEach(() => {
        played.length = 0
        Object.defineProperty(HTMLElement.prototype, 'animate', {
          configurable: true,
          writable: true,
          value(this: HTMLElement, keyframes: Keyframe[]) {
            const animation = { cancel: vi.fn(), onfinish: null }
            played.push({ target: this, keyframes, shown: figure(this), animation })
            return animation
          },
        })
      })
      afterEach(() => {
        delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
      })
      const stage = () => screen.getByRole('dialog').querySelector('.explain-stage') as HTMLElement
      const live = () => stage().firstElementChild as HTMLElement
      const copies = () => Array.from(stage().querySelectorAll<HTMLElement>('.step-copy'))
      const entrance = () => played.filter(({ target }) => target === live()).at(-1)?.keyframes[0]
      /** What the content and the copy held when the latest step asked for their animations. */
      const atTheCall = () => ({
        live: played.filter(({ target }) => target === live()).at(-1)?.shown,
        copy: played.filter(({ target }) => target.classList.contains('step-copy')).at(-1)?.shown,
      })

      it('lays the outgoing selection over the new one, still and hidden, and slides › forward and ‹ back', () => {
        render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionUnit={USD} /></DetailPanelProvider>)
        fireEvent.click(screen.getByTestId('echart'))
        // The first open is the dialog's own entrance: no step.
        expect(copies()).toEqual([])
        fireEvent.click(screen.getByRole('button', { name: 'Next: Sep' }))
        expect(screen.getByRole('dialog', { name: 'Sep' })).toBeTruthy()
        const [copy] = copies()
        expect(figure(copy)).toBe('$200.00')
        expect(copy.getAttribute('aria-hidden')).toBe('true')
        expect(copy.hasAttribute('inert')).toBe(true)
        expect(figure(live())).toBe('$300.00')
        expect(live().querySelector('[aria-live="polite"]')?.textContent).toContain('Sep: ')
        expect(entrance()).toEqual({ opacity: 0, translate: '12px 0' })
        // Committed before anything moved: the entrance is September's, the leaving copy August's.
        expect(atTheCall()).toEqual({ live: '$300.00', copy: '$200.00' })
        // By key, back: no queue — the first copy went with its step, and the new one holds September.
        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowLeft' })
        expect(screen.getByRole('dialog', { name: 'Aug' })).toBeTruthy()
        expect(copies()).toHaveLength(1)
        expect(figure(copies()[0])).toBe('$300.00')
        expect(figure(live())).toBe('$200.00')
        expect(entrance()).toEqual({ opacity: 0, translate: '-12px 0' })
        expect(atTheCall()).toEqual({ live: '$200.00', copy: '$300.00' })
        // The copy goes when its fade ends.
        played.find(({ target }) => target === copies()[0])?.animation.onfinish?.()
        expect(copies()).toEqual([])
      })
    })
  })

  // Decision D23 (2026-12-09 dialog surfaces): as a modal, a dialog the reader closed must never come back
  // over the page uninvited — not when a refetch rebuilds the page's selection, nor when the card's title
  // follows the data. A selection the page sets opens it once per id (and scope); the reader's own acts
  // open it whenever they like.
  describe('a closed explain dialog never reopens by itself (decision D23)', () => {
    const page = (selection: ChartSelection | null, title = base.title) => (
      <DetailPanelProvider><ChartCard {...base} title={title} option={HISTORY} selection={selection} selectionAdapter={() => august} /></DetailPanelProvider>
    )
    const subtitle = () => screen.getByRole('dialog').querySelector('.dialog-subtitle')?.textContent

    it('stays closed when the page rebuilds the same selection as a new object', () => {
      const { rerender } = render(page(august))
      expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      rerender(page({ ...august, values: [...august.values] })) // a background refetch's answer
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.queryByText(/^Pinned:/)).toBeNull()
    })

    it('stays closed when the card’s title changes', () => {
      const { rerender } = render(page(august))
      fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
      rerender(page(august, 'Net worth — 3 accounts'))
      expect(screen.queryByRole('dialog')).toBeNull()
      // The card also stays closed when it owns the selection.
      cleanup()
      const own = (title: string) => <DetailPanelProvider><ChartCard {...base} title={title} option={HISTORY} selectionUnit={USD} /></DetailPanelProvider>
      const again = render(own(base.title))
      fireEvent.click(screen.getByTestId('echart'))
      fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
      again.rerender(own('Net worth — 3 accounts'))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.queryByText(/^Pinned:/)).toBeNull()
    })

    it('stays closed when its section is shown again; one that arrived while hidden still opens', () => {
      const inSection = (visible: boolean) => (
        <DetailPanelProvider><LocalSectionVisibility.Provider value={visible}>
          <ChartCard {...base} option={HISTORY} selection={august} />
        </LocalSectionVisibility.Provider></DetailPanelProvider>
      )
      const { rerender } = render(inSection(true))
      fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
      rerender(inSection(false))
      rerender(inSection(true))
      expect(screen.queryByRole('dialog')).toBeNull()
      cleanup()
      const hidden = render(inSection(false))
      expect(screen.queryByRole('dialog')).toBeNull()
      hidden.rerender(inSection(true))
      expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
    })

    it('opens for a new id the page sets — a new ?month=', () => {
      const { rerender } = render(page(august))
      fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
      rerender(page({ ...august, id: 'sep', period: '2026-09-01', label: 'September' }))
      expect(screen.getByRole('dialog', { name: 'September' })).toBeTruthy()
      // ...and after a clear, the same id set again is new to the dialog.
      fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
      rerender(page(null))
      rerender(page(august))
      expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
    })

    it('discards a closed inspection so expanding the chart starts clean', () => {
      render(<DetailPanelProvider><ChartCard {...base} option={HISTORY} selectionUnit={USD} /></DetailPanelProvider>)
      fireEvent.click(screen.getByTestId('echart'))
      fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
      fireEvent.click(screen.getByRole('button', { name: 'Expand Net worth' }))
      expect(document.querySelector('.chart-inline-selection')).toBeNull()
      fireEvent.click(screen.getByTestId('echart'))
      expect(document.querySelector('.chart-inline-selection')).toBeTruthy()
    })

    it('opens on every other act of the reader’s after a close: a click on the chart, a Table row', () => {
      const withTable = (selection: ChartSelection | null) => (
        <DetailPanelProvider><ChartCard {...base} option={HISTORY} selection={selection} selectionAdapter={() => august}
          csv={() => ({ headers: ['Month', 'Net worth'], rows: [['August', 200]] })} rowSelection={() => august} /></DetailPanelProvider>
      )
      const { rerender } = render(withTable(august))
      fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
      fireEvent.click(screen.getByTestId('echart'))
      expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
      rerender(withTable({ ...august }))
      fireEvent.click(screen.getByRole('button', { name: 'Table' }))
      fireEvent.click(screen.getByRole('button', { name: 'Inspect August' }))
      expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
    })

    // Round 3, the Taxes lane review: a page's own detail (CompositionPanel, AllocationPanel) clears the
    // selection through the page; the dialog would hold nothing, so it leaves with it.
    const PageWithClear = () => {
      const [current, setCurrent] = useState<ChartSelection | null>(august)
      return <ChartCard {...base} option={HISTORY} selection={current} onSelectionChange={setCurrent} selectionAdapter={() => august}
        renderSelection={(selected) => <SelectionDetail selection={selected} chartTitle="Net worth" onClear={() => setCurrent(null)} />} />
    }

    it('closes when the page lets its selection go — the page’s own Clear selection', () => {
      render(<DetailPanelProvider><PageWithClear /></DetailPanelProvider>)
      const dialog = screen.getByRole('dialog', { name: 'August' })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Clear selection' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.queryByText('Pinned: August')).toBeNull()
      // Picked again, it is new to the dialog.
      fireEvent.click(screen.getByTestId('echart'))
      expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
    })

    // ...and fades out as the reader saw it, as after the card's own Clear selection: the provider copies
    // the dialog as it closes, so the close must come before the commit that takes the detail out.
    it('fades out with its detail in the exit copy when the page lets its selection go', () => {
      Object.defineProperty(HTMLElement.prototype, 'animate', { value: () => ({}), configurable: true, writable: true })
      try {
        render(<DetailPanelProvider><PageWithClear /></DetailPanelProvider>)
        fireEvent.click(within(screen.getByRole('dialog', { name: 'August' })).getByRole('button', { name: 'Clear selection' }))
        expect(screen.queryByRole('dialog')).toBeNull()
        const ghost = document.querySelector('.dialog.is-leaving') as HTMLElement
        expect(figure(ghost)).toBe('$200.00')
        expect(within(ghost).getByRole('button', { name: 'Clear selection', hidden: true })).toBeTruthy()
      } finally {
        delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
      }
    })

    it('hands an open dialog the new words', () => {
      const { rerender } = render(page(august))
      expect(subtitle()).toBe('Net worth')
      rerender(page({ ...august, label: 'August 2026' }, 'Net worth — 3 accounts'))
      expect(screen.getByRole('dialog', { name: 'August 2026' })).toBeTruthy()
      expect(subtitle()).toBe('Net worth — 3 accounts')
    })

    it('leaves a dialog opened over it in place when the page rebuilds its selection', () => {
      const september: ChartSelection = { ...august, id: 'sep', period: '2026-09-01', label: 'September' }
      const two = (selection: ChartSelection) => <DetailPanelProvider>
        <ChartCard {...base} option={HISTORY} selection={selection} selectionAdapter={() => august} />
        <ChartCard {...base} title="Second chart" exportName="second-chart" option={HISTORY} selectionAdapter={() => september} />
      </DetailPanelProvider>
      const { rerender } = render(two(august))
      fireEvent.click(screen.getAllByTestId('echart')[1])
      expect(screen.getByRole('dialog', { name: 'September' })).toBeTruthy()
      rerender(two({ ...august }))
      expect(screen.getByRole('dialog', { name: 'September' })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Back to August' }))
      expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
    })

    // main.tsx renders the app in StrictMode: in development every card mounts, unmounts and mounts
    // again, and the unmount closes the dialog the first mount opened. The page-set selection still
    // opens it, as in production; a reader’s close still holds after that.
    it('opens a page-set selection under StrictMode’s double mount, and a close still holds', () => {
      const { rerender } = render(<StrictMode>{page(august)}</StrictMode>)
      expect(screen.getByRole('dialog', { name: 'August' })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
      rerender(<StrictMode>{page({ ...august })}</StrictMode>)
      expect(screen.queryByRole('dialog')).toBeNull()
    })
  })
})

// The readout (2026-12-15 design review, idea 4): a time-series card's legend row reads the column under the pointer.
describe('ChartCard readout', () => {
  const MONTHS = ['Jun 2026', 'Jul 2026', 'Aug 2026']
  const STACK = {
    grid: grid(),
    legend: legendFor(3),
    tooltip: axisTooltip({ groups: ['Rent', 'Food'], shareOf: true, pointer: 'shadow' }),
    xAxis: monthAxis(MONTHS, { gap: true }),
    yAxis: { type: 'value' },
    series: [
      { type: 'bar', stack: 's', name: 'Rent', data: [300, 300, 320] },
      { type: 'bar', stack: 's', name: 'Food', data: [100, 140, 80] },
      { type: 'line', name: 'Net pay', data: [900, 900, 950] },
    ],
  } as unknown as EChartsOption
  const fakeChart = () => {
    const calls: unknown[] = []
    const chart = {
      calls,
      dispatchAction: vi.fn((action: unknown) => { calls.push(action) }),
      setOption: vi.fn((option: unknown) => { calls.push(option) }),
      getOption: vi.fn(() => ({ animation: 'auto' })),
      getDataURL: vi.fn(() => { calls.push('snapshot'); return 'data:image/png;base64,X' }),
      convertToPixel: vi.fn((_finder: unknown, column: number) => 100 + column * 10),
      getHeight: vi.fn(() => 300),
    }
    return { chart, ref: { current: chart as unknown as EChartsInstance } }
  }
  const plotOption = () => echartProps.current.option as Record<string, Record<string, unknown>>
  const item = (name: string) => screen.getByTitle(new RegExp(`^(Hide|Show) ${name}$`))

  it('turns the tooltip off for a readout card and marks the column with the band; other cards keep theirs', () => {
    render(<ChartCard {...base} option={STACK} readout />)
    expect(plotOption().tooltip).toMatchObject({ trigger: 'axis', showContent: false, axisPointer: { type: 'shadow', shadowStyle: { color: READOUT_BAND } } })
    expect(plotOption().legend.show).toBe(false)
    expect(document.querySelector('.chart-readout-month')?.textContent).toBe('Aug 2026')
    cleanup()
    render(<ChartCard {...base} option={STACK} />)
    expect(plotOption()).toBe(STACK)
    expect(document.querySelector('.chart-readout')).toBeNull()
    expect(echartProps.current.onAxisHover).toBeUndefined()
  })

  it('keeps the tooltip where the option cannot carry a readout', () => {
    const pie = { tooltip: { trigger: 'item' }, legend: {}, series: [{ type: 'pie', data: [] }] } as unknown as EChartsOption
    render(<ChartCard {...base} option={pie} readout />)
    expect(plotOption()).toBe(pie)
    expect(document.querySelector('.chart-readout')).toBeNull()
  })

  it("reads the engine's axis pointer, and rests on the page's month when it leaves", () => {
    render(<ChartCard {...base} option={STACK} readout={{ rest: 0 }} />)
    const head = () => document.querySelector('.chart-readout-month')?.textContent
    expect(head()).toBe('Jun 2026')
    act(() => (echartProps.current.onAxisHover as (c: number | null) => void)(1))
    expect(head()).toBe('Jul 2026')
    act(() => (echartProps.current.onAxisHover as (c: number | null) => void)(null))
    expect(head()).toBe('Jun 2026')
  })

  it("toggles a series through the engine's own legend action, and mirrors the engine's answer to the page", () => {
    const { chart, ref } = fakeChart()
    const onLegendChange = vi.fn()
    render(<ChartCard {...base} option={STACK} readout instanceRef={ref} onLegendChange={onLegendChange} />)
    fireEvent.click(item('Food'))
    expect(chart.dispatchAction).toHaveBeenLastCalledWith({ type: 'legendToggleSelect', name: 'Food' })
    // EChart's legendselectchanged handler hands the engine's map on through onLegendChange.
    const selected = { Rent: true, Food: false, 'Net pay': true }
    act(() => (echartProps.current.onLegendChange as (s: Record<string, boolean>) => void)(selected))
    expect(onLegendChange).toHaveBeenCalledWith(selected)
    expect(item('Food').getAttribute('aria-pressed')).toBe('false')
    expect(item('Rent').textContent).toContain('100.0%')
  })

  it('lets the plot take the focus: arrows move the band, Escape takes it away', () => {
    const { chart, ref } = fakeChart()
    render(<ChartCard {...base} option={STACK} readout instanceRef={ref} />)
    const plot = document.querySelector('.chart-readout-plot') as HTMLElement
    expect(plot.tabIndex).toBe(0)
    expect(plot.getAttribute('aria-label')).toContain('arrow keys')
    fireEvent.keyDown(plot, { key: 'ArrowLeft' })
    expect(chart.dispatchAction).toHaveBeenLastCalledWith({ type: 'showTip', x: 110, y: 150 })
    expect(document.querySelector('.chart-readout-month')?.textContent).toBe('Jul 2026')
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    act(() => { plot.dispatchEvent(escape) })
    expect(escape.defaultPrevented).toBe(true)
    expect(chart.dispatchAction).toHaveBeenLastCalledWith({ type: 'hideTip' })
    expect(document.querySelector('.chart-readout-month')?.textContent).toBe('Aug 2026')
  })

  it('exports a picture that still has its legend', async () => {
    const { chart, ref } = fakeChart()
    render(<ChartCard {...base} option={STACK} readout instanceRef={ref} />)
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'PNG' }))
    const at = chart.calls.indexOf('snapshot')
    expect(at).toBeGreaterThan(0)
    expect(chart.calls[at - 1]).toMatchObject({ legend: { show: true }, grid: { top: grid().top } })
    expect(chart.calls[at + 1]).toMatchObject({ legend: { show: false } })
  })
})
