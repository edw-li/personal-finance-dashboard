import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EChartsOption } from '../charts/echarts'
import { BAR_MARKS, LINE, grid, monthAxis } from '../charts/grammar'
import { legendFor } from '../charts/legend'
import { readoutSpec } from '../charts/readout'
import type { ReadoutSpec } from '../charts/readout'
import { PALETTE } from '../charts/theme'
import { axisTooltip } from '../charts/tooltip'
import ChartReadout from './ChartReadout'
import type { ChartReadoutProps, ReadoutHandle } from './ChartReadout'

// Made-up figures.
const MONTHS = ['Jun 2026', 'Jul 2026', 'Aug 2026', 'Sep 2026', 'Oct 2026']
const OPTION = {
  grid: grid(),
  legend: legendFor(3),
  tooltip: axisTooltip({ groups: ['Rent', 'Food'], shareOf: true, pointer: 'shadow' }),
  xAxis: monthAxis(MONTHS, { gap: true }),
  yAxis: { type: 'value' },
  series: [
    { ...BAR_MARKS, type: 'bar', stack: 's', name: 'Rent', color: PALETTE[0], data: [100, 200, 300, 400, 500] },
    { ...BAR_MARKS, type: 'bar', stack: 's', name: 'Food', color: PALETTE[1], data: [100, 50, 100, 100, 1500] },
    { ...LINE, name: 'Net pay', color: PALETTE[3], data: [900, 900, 950, 950, 990] },
  ],
} as unknown as EChartsOption
const SPEC = readoutSpec(OPTION) as ReadoutSpec

afterEach(cleanup)

function mount(props: Partial<ChartReadoutProps> = {}) {
  const handle = createRef<ReadoutHandle>()
  const plot = document.createElement('div')
  document.body.appendChild(plot)
  const onToggle = vi.fn()
  const onMark = vi.fn()
  const view = render(
    <ChartReadout spec={SPEC} rest={null} window={null} onToggle={onToggle} onMark={onMark} plotRef={{ current: plot }}
      title="Monthly spending" patterns={false} handleRef={handle} {...props} />,
  )
  const head = () => view.container.querySelector('.chart-readout-month')?.textContent
  const item = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) })
  const key = (k: string) => {
    let taken = false
    act(() => { taken = handle.current?.key({ key: k } as never) ?? false })
    return taken
  }
  return { handle, plot, onToggle, onMark, view, head, item, key }
}

describe('ChartReadout — the legend row that reads the chart', () => {
  it('rests on the latest column, saying so, with every series’ value and share in legend order', () => {
    const { head, item, view } = mount()
    expect(head()).toBe('Oct 2026')
    expect(view.container.querySelector('.chart-readout-tag')?.textContent).toContain('latest')
    expect(view.container.querySelector('.chart-readout-tag')?.hasAttribute('data-blank')).toBe(false)
    expect(item('Rent')?.textContent).toContain('Rent$500.0025.0%')
    expect(item('Food')?.textContent).toContain('Food$1,500.0075.0%')
    expect(item('Net pay')?.textContent).toContain('Net pay$990.00')
    expect(view.container.querySelector('.chart-readout-total')?.textContent).toContain('Total$2,000.00')
    expect(screen.getAllByRole('button').map((b) => b.querySelector('.chart-readout-name')?.textContent)).toEqual(['Rent', 'Food', 'Net pay'])
  })

  it("rests on the page's selected month instead, kept inside the window the plot shows", () => {
    expect(mount({ rest: 1 }).head()).toBe('Jul 2026')
    cleanup()
    const { head, view } = mount({ rest: null, window: { startValue: 0, endValue: 2 } })
    expect(head()).toBe('Aug 2026')
    expect(view.container.querySelector('.chart-readout-tag')?.textContent).toContain('latest')
  })

  it('reads the column under the axis pointer, and goes back to rest when it leaves', () => {
    const { handle, head, view } = mount()
    act(() => handle.current?.axis(1))
    expect(head()).toBe('Jul 2026')
    expect(view.container.querySelector('.chart-readout-tag')?.hasAttribute('data-blank')).toBe(true)
    act(() => handle.current?.axis(null))
    expect(head()).toBe('Oct 2026')
  })

  it('reserves the widths of the longest figures on the row, whichever column it reads', () => {
    const { handle, view } = mount()
    const style = () => (view.container.querySelector('.chart-readout') as HTMLElement).getAttribute('style')
    const before = style()
    expect(before).toContain(`--readout-value: ${'$1,500.00'.length}ch`)
    act(() => handle.current?.axis(0))
    expect(style()).toBe(before)
  })

  it('steps with the arrow keys inside the window, Home and End to its ends, marking each column; Escape returns to rest', () => {
    const { head, key, onMark } = mount({ window: { startValue: 1, endValue: 3 } })
    expect(head()).toBe('Sep 2026')
    expect(key('ArrowLeft')).toBe(true)
    expect(head()).toBe('Aug 2026')
    expect(onMark).toHaveBeenLastCalledWith(2)
    key('Home')
    expect(head()).toBe('Jul 2026')
    key('ArrowLeft')
    expect(head()).toBe('Jul 2026')
    key('End')
    expect(head()).toBe('Sep 2026')
    key('ArrowRight')
    expect(head()).toBe('Sep 2026')
    // Back on the rest column by the keys is still a column marked: Escape takes the band away.
    expect(key('Escape')).toBe(true)
    expect(onMark).toHaveBeenLastCalledWith(null)
    expect(head()).toBe('Sep 2026')
    // At rest, Escape is not the readout's: the page (an expanded chart's dialog) keeps it.
    expect(key('Escape')).toBe(false)
    expect(key('a')).toBe(false)
  })

  it('announces keyboard moves only — a pointer moving across the plot says nothing', () => {
    const { handle, key, view } = mount()
    const live = view.container.querySelector('[aria-live="polite"]')
    act(() => handle.current?.axis(1))
    act(() => handle.current?.axis(2))
    expect(live?.textContent).toBe('')
    // The keys move on from the column the pointer left.
    key('ArrowLeft')
    expect(live?.textContent).toContain('Jul 2026')
    expect(live?.textContent).toContain('Rent $200.00, 80.0%')
    expect(view.container.querySelector('.chart-readout')?.hasAttribute('aria-live')).toBe(false)
  })

  it('goes back to rest when the plot loses the focus', () => {
    const { handle, head, key, onMark } = mount()
    key('Home')
    act(() => handle.current?.blur())
    expect(head()).toBe('Oct 2026')
    expect(onMark).toHaveBeenLastCalledWith(null)
  })

  it("keeps a finger's column when it lifts, until a tap lands somewhere else", () => {
    const { handle, head, plot, onMark } = mount()
    act(() => handle.current?.pointerDown('touch'))
    act(() => handle.current?.axis(1))
    act(() => handle.current?.axis(null))
    expect(head()).toBe('Jul 2026')
    act(() => { plot.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    expect(head()).toBe('Jul 2026')
    act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    expect(head()).toBe('Oct 2026')
    expect(onMark).toHaveBeenLastCalledWith(null)
    // A mouse afterwards leaves as a mouse does.
    act(() => handle.current?.pointerDown('mouse'))
    act(() => handle.current?.axis(2))
    act(() => handle.current?.axis(null))
    expect(head()).toBe('Oct 2026')
  })

  it('is the legend: an item toggles its series, and a hidden one stays in the row, off, out of the shares', () => {
    const { handle, item, onToggle, view } = mount()
    fireEvent.click(item('Food'))
    expect(onToggle).toHaveBeenCalledWith('Food')
    // The engine's legendselectchanged, as EChart hands it on.
    act(() => handle.current?.legend({ Rent: true, Food: false, 'Net pay': true }))
    expect(item('Food')?.getAttribute('aria-pressed')).toBe('false')
    expect(item('Food')?.hasAttribute('data-off')).toBe(true)
    expect(item('Food')?.textContent).toContain('Food—')
    expect(item('Rent')?.textContent).toContain('Rent$500.00100.0%')
    expect(view.container.querySelector('.chart-readout-total')?.textContent).toContain('Total$500.00')
  })

  it("lets the option's own selection win over the last legend event, as EChart's repaint does", () => {
    const { handle, item } = mount({ optionSelected: { Food: true, 'Net pay': false } })
    expect(item('Net pay')?.getAttribute('aria-pressed')).toBe('false')
    act(() => handle.current?.legend({ Rent: false, Food: false, 'Net pay': false }))
    expect(item('Rent')?.getAttribute('aria-pressed')).toBe('false')
    expect(item('Food')?.getAttribute('aria-pressed')).toBe('true')
  })

  it("wears each fill's texture under Chart patterns, over its colour", () => {
    const { item } = mount({ patterns: true })
    const swatch = (name: string) => item(name).querySelector('.chart-readout-swatch') as HTMLElement
    expect(swatch('Rent')?.getAttribute('data-decal')).toBe('0')
    expect(swatch('Food')?.getAttribute('data-decal')).toBe('1')
    expect(swatch('Net pay')?.hasAttribute('data-decal')).toBe(false)
    expect(swatch('Rent').style.backgroundColor).toBe('var(--chart-1)')
    cleanup()
    const plain = mount({ patterns: false })
    expect(plain.item('Rent').querySelector('.chart-readout-swatch')?.hasAttribute('data-decal')).toBe(false)
  })
})
