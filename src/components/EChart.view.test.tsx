import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EChartsOption } from '../charts/echarts'

// The engine, the entrance and the dissolve are all stood in for: this file is about WHEN EChart
// asks for a dissolve. The dissolve itself is tested in charts/dissolve.test.ts.
vi.mock('../charts/echarts', () => {
  class FakeChart {
    group = ''
    order: string[]
    setOption = vi.fn(() => { this.order.push('paint') })
    dispose = vi.fn()
    resize = vi.fn()
    dispatchAction = vi.fn()
    getWidth = vi.fn(() => 0)
    getHeight = vi.fn(() => 0)
    getOption = vi.fn(() => ({}))
    on() {}
    constructor(order: string[]) { this.order = order }
  }
  const instances: FakeChart[] = []
  const order: string[] = []
  return {
    echarts: { init: vi.fn(() => { const chart = new FakeChart(order); instances.push(chart); return chart }), connect: vi.fn() },
    registerThemeVersion: vi.fn(() => 'finance'),
    themeName: () => 'finance',
    __instances: instances,
    __order: order,
  }
})
vi.mock('../charts/entrance', () => ({
  canStage: vi.fn(() => true),
  entranceRunning: vi.fn(() => false),
  finishEntrance: vi.fn(),
  layoutOption: vi.fn((option: object) => option),
  settleStillLines: vi.fn(),
  startEntrance: vi.fn(),
  suspendEntrance: vi.fn(() => null),
}))
vi.mock('../charts/dissolve', () => ({
  holdPicture: vi.fn(),
  dissolve: vi.fn(),
  endDissolve: vi.fn(),
}))

import EChart from './EChart'
import * as chartsModule from '../charts/echarts'
import { dissolve, endDissolve, holdPicture } from '../charts/dissolve'
import { suspendEntrance } from '../charts/entrance'

const { __instances: instances, __order: order } = chartsModule as unknown as {
  __instances: { setOption: ReturnType<typeof vi.fn>; dispatchAction: ReturnType<typeof vi.fn> }[]
  __order: string[]
}
const lastChart = () => instances[instances.length - 1]
const lines = (v: number) => ({ series: [{ type: 'line', data: [1, v] }] }) as EChartsOption
const PICTURE = { tagName: 'CANVAS' } as unknown as HTMLCanvasElement

beforeEach(() => {
  order.length = 0
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.mocked(holdPicture).mockReset().mockImplementation(() => { order.push('hold'); return PICTURE })
  vi.mocked(dissolve).mockReset().mockImplementation(() => { order.push('dissolve') })
  vi.mocked(endDissolve).mockReset()
  vi.mocked(suspendEntrance).mockReset().mockReturnValue(null)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('EChart dissolves to a new view of the same card', () => {
  it('holds the old picture before the repaint and dissolves from it after', () => {
    const { rerender } = render(<EChart ariaLabel="test chart" option={lines(2)} view="group" />)
    const chart = lastChart()
    order.length = 0
    rerender(<EChart ariaLabel="test chart" option={lines(3)} view="owner" />)
    // Before the engine paints the new option, or the copy would be of the new picture.
    expect(order).toEqual(['hold', 'paint', 'dissolve'])
    expect(holdPicture).toHaveBeenCalledWith(chart)
    expect(dissolve).toHaveBeenCalledWith(chart, PICTURE)
  })

  it('never dissolves the first paint: that is the entrance’s', () => {
    render(<EChart ariaLabel="test chart" option={lines(2)} view="group" />)
    expect(holdPicture).not.toHaveBeenCalled()
    expect(dissolve).not.toHaveBeenCalled()
  })

  it('leaves a repaint of the same view alone (a revalidation, a scope change)', () => {
    const { rerender } = render(<EChart ariaLabel="test chart" option={lines(2)} view="group" />)
    rerender(<EChart ariaLabel="test chart" option={lines(3)} view="group" />)
    expect(lastChart().setOption).toHaveBeenCalledTimes(2)
    expect(holdPicture).not.toHaveBeenCalled()
    // …and a chart that names no view never dissolves at all.
    cleanup()
    const plain = render(<EChart ariaLabel="test chart" option={lines(2)} />)
    plain.rerender(<EChart ariaLabel="test chart" option={lines(3)} />)
    expect(holdPicture).not.toHaveBeenCalled()
  })

  it('waits for the picture: a view whose data arrives later dissolves when it is painted', () => {
    const first = lines(2)
    const { rerender } = render(<EChart ariaLabel="test chart" option={first} view="month" />)
    const chart = lastChart()
    // The control is pressed; the option is still the old view's (its feed is out).
    rerender(<EChart ariaLabel="test chart" option={first} view="year" />)
    expect(chart.setOption).toHaveBeenCalledTimes(1)
    expect(holdPicture).not.toHaveBeenCalled()
    // The feed lands.
    rerender(<EChart ariaLabel="test chart" option={lines(9)} view="year" />)
    expect(dissolve).toHaveBeenCalledTimes(1)
    // The next repaint of that view is an ordinary one.
    rerender(<EChart ariaLabel="test chart" option={lines(10)} view="year" />)
    expect(dissolve).toHaveBeenCalledTimes(1)
  })

  it('cuts, as before, when the picture cannot be held', () => {
    vi.mocked(holdPicture).mockReturnValue(null)
    const { rerender } = render(<EChart ariaLabel="test chart" option={lines(2)} view="group" />)
    rerender(<EChart ariaLabel="test chart" option={lines(3)} view="owner" />)
    expect(lastChart().setOption).toHaveBeenCalledTimes(2)
    expect(dissolve).not.toHaveBeenCalled()
  })

  it('does not dissolve over an entrance that is still drawing', () => {
    const { rerender } = render(<EChart ariaLabel="test chart" option={lines(2)} view="group" />)
    vi.mocked(suspendEntrance).mockReturnValueOnce(120) // carried on by this repaint
    rerender(<EChart ariaLabel="test chart" option={lines(3)} view="owner" />)
    expect(holdPicture).not.toHaveBeenCalled()
    // The view it arrived at is the one on screen: the next same-view repaint is not a change.
    rerender(<EChart ariaLabel="test chart" option={lines(4)} view="owner" />)
    expect(holdPicture).not.toHaveBeenCalled()
  })

  it('does not dissolve under reduced motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
    const { rerender } = render(<EChart ariaLabel="test chart" option={lines(2)} view="group" />)
    rerender(<EChart ariaLabel="test chart" option={lines(3)} view="owner" />)
    expect(lastChart().setOption).toHaveBeenCalledTimes(2)
    expect(holdPicture).not.toHaveBeenCalled()
  })

  it('takes a window change of the new view as the morph it is, and remembers the view', () => {
    const zoomed = (startValue: number) => ({
      xAxis: { type: 'category', data: ['a', 'b', 'c', 'd'] },
      dataZoom: [{ type: 'inside', startValue, endValue: 3 }],
      series: [{ type: 'line', data: [1, 2, 3, 4] }],
    }) as EChartsOption
    const { rerender } = render(<EChart ariaLabel="test chart" option={zoomed(0)} zoomWindow={{ startValue: 0, endValue: 3 }} view="a" />)
    const chart = lastChart()
    // Same option but for its window: the fast path morphs it, whatever the view is called.
    rerender(<EChart ariaLabel="test chart" option={zoomed(1)} zoomWindow={{ startValue: 1, endValue: 3 }} view="b" />)
    expect(chart.dispatchAction).toHaveBeenCalledTimes(1)
    expect(holdPicture).not.toHaveBeenCalled()
    // A later rebuild in view "b" is therefore not a change of view.
    rerender(<EChart ariaLabel="test chart" option={{ ...zoomed(1), series: [{ type: 'line', data: [4, 3, 2, 1] }] } as EChartsOption} zoomWindow={{ startValue: 1, endValue: 3 }} view="b" />)
    expect(chart.setOption).toHaveBeenCalledTimes(2)
    expect(holdPicture).not.toHaveBeenCalled()
  })

  it('drops a dissolve with the chart it was drawn over', () => {
    const { container, unmount } = render(<EChart ariaLabel="test chart" option={lines(2)} view="group" />)
    const host = container.querySelector('[role="img"]')
    unmount()
    expect(endDissolve).toHaveBeenCalledWith(host)
  })
})
