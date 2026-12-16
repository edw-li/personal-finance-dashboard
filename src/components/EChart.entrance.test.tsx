import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EChartsOption } from '../charts/echarts'

// The engine and the entrance are both stood in for: this file is about what EChart asks of the
// entrance when a repaint or a resize lands while one is running. The entrance itself is driven
// against the real engine in charts/entrance/entrance.ssr.test.ts.
vi.mock('../charts/echarts', () => {
  class FakeChart {
    group = ''
    setOption = vi.fn()
    dispose = vi.fn()
    resize = vi.fn()
    dispatchAction = vi.fn()
    getWidth = vi.fn(() => 0)
    getHeight = vi.fn(() => 0)
    getOption = vi.fn(() => ({}))
    on() {}
  }
  const instances: FakeChart[] = []
  return {
    echarts: { init: vi.fn(() => { const chart = new FakeChart(); instances.push(chart); return chart }), connect: vi.fn() },
    registerThemeVersion: vi.fn(() => 'finance'),
    themeName: () => 'finance',
    __instances: instances,
  }
})
vi.mock('../charts/entrance', () => ({
  canStage: vi.fn(() => true),
  entranceRunning: vi.fn(() => false),
  finishEntrance: vi.fn(),
  // Marks what it was handed, so a staged paint can be told from a still one.
  layoutOption: vi.fn((option: object) => ({ ...option, __layout: true })),
  settleStillLines: vi.fn(),
  startEntrance: vi.fn(),
  suspendEntrance: vi.fn(() => null),
}))

import EChart from './EChart'
import * as chartsModule from '../charts/echarts'
import { entranceRunning, startEntrance, suspendEntrance } from '../charts/entrance'

interface FakeChartLike {
  setOption: ReturnType<typeof vi.fn>
  dispatchAction: ReturnType<typeof vi.fn>
  resize: ReturnType<typeof vi.fn>
  getWidth: ReturnType<typeof vi.fn>
}
const instances = (chartsModule as unknown as { __instances: FakeChartLike[] }).__instances
const lastChart = () => instances[instances.length - 1]
const lines = (v: number) => ({ series: [{ type: 'line', data: [1, v] }] }) as EChartsOption
const painted = (chart: FakeChartLike) => chart.setOption.mock.calls.at(-1)![0] as { __layout?: boolean; animationDuration?: number }

let resizeNotify: (() => void)[] = []
beforeEach(() => {
  resizeNotify = []
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { resizeNotify.push(cb) }
    observe() {}
    disconnect() {}
  })
  vi.mocked(startEntrance).mockClear()
  vi.mocked(suspendEntrance).mockReset().mockReturnValue(null)
  vi.mocked(entranceRunning).mockReset().mockReturnValue(false)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('EChart carries a running entrance across what the reader did not ask for', () => {
  it('starts the mount’s entrance from the beginning', () => {
    render(<EChart ariaLabel="test chart" option={lines(2)} independentLines />)
    const chart = lastChart()
    expect(painted(chart).__layout).toBe(true)
    expect(startEntrance).toHaveBeenCalledTimes(1)
    expect(startEntrance).toHaveBeenCalledWith(chart, true, 0)
  })

  it('carries it on, from the same instant, when a new option lands mid-entrance', () => {
    // A second feed just behind the first: the page rebuilds its option 180ms into the entrance.
    const { rerender } = render(<EChart ariaLabel="test chart" option={lines(2)} />)
    const chart = lastChart()
    vi.mocked(suspendEntrance).mockReturnValueOnce(180)
    rerender(<EChart ariaLabel="test chart" option={lines(3)} />)
    // Staged again, on the new picture, and resumed where the first one was.
    expect(chart.setOption).toHaveBeenCalledTimes(2)
    expect(painted(chart).__layout).toBe(true)
    expect(startEntrance).toHaveBeenCalledTimes(2)
    expect(startEntrance).toHaveBeenLastCalledWith(chart, false, 180)
  })

  it('repaints already-drawn once the entrance has ended, or the reader ended it', () => {
    const { rerender } = render(<EChart ariaLabel="test chart" option={lines(2)} />)
    const chart = lastChart()
    // Nothing running: suspendEntrance has nothing to hand back.
    rerender(<EChart ariaLabel="test chart" option={lines(3)} />)
    expect(chart.setOption).toHaveBeenCalledTimes(2)
    expect(painted(chart).__layout).toBeUndefined()
    expect(painted(chart).animationDuration).toBe(0)
    expect(startEntrance).toHaveBeenCalledTimes(1)
  })

  it('carries it on at the new size when the card is resized mid-entrance', () => {
    render(<EChart ariaLabel="test chart" option={lines(2)} independentLines />)
    const chart = lastChart()
    chart.getWidth.mockReturnValue(800) // the element is jsdom's 0-wide: they disagree
    vi.mocked(suspendEntrance).mockReturnValueOnce(95)
    resizeNotify.forEach((fire) => fire())
    expect(chart.resize).toHaveBeenCalledTimes(1)
    expect(startEntrance).toHaveBeenLastCalledWith(chart, true, 95)
    // Resized again after it has ended: a plain refit, no entrance.
    resizeNotify.forEach((fire) => fire())
    expect(chart.resize).toHaveBeenCalledTimes(2)
    expect(startEntrance).toHaveBeenCalledTimes(2)
  })

  it('carries it on at a new window when the saved range lands mid-entrance, instead of morphing', () => {
    // The zoom-only fast path morphs the series with a dataZoom action, which ends an entrance.
    // While the chart is still arriving, the new window is painted and the entrance carries on.
    const zoomed = (startValue: number) => ({
      xAxis: { type: 'category', data: ['a', 'b', 'c', 'd'] },
      dataZoom: [{ type: 'inside', startValue, endValue: 3 }],
      series: [{ type: 'line', data: [1, 2, 3, 4] }],
    }) as EChartsOption
    const { rerender } = render(<EChart ariaLabel="test chart" option={zoomed(0)} zoomWindow={{ startValue: 0, endValue: 3 }} />)
    const chart = lastChart()
    vi.mocked(entranceRunning).mockReturnValue(true)
    vi.mocked(suspendEntrance).mockReturnValueOnce(60)
    rerender(<EChart ariaLabel="test chart" option={zoomed(2)} zoomWindow={{ startValue: 2, endValue: 3 }} />)
    expect(chart.dispatchAction).not.toHaveBeenCalled()
    expect(chart.setOption).toHaveBeenCalledTimes(2)
    expect(painted(chart).__layout).toBe(true)
    expect(startEntrance).toHaveBeenLastCalledWith(chart, false, 60)
    // Once it has arrived, the same kind of change is the reader's range chip: it morphs.
    vi.mocked(entranceRunning).mockReturnValue(false)
    rerender(<EChart ariaLabel="test chart" option={zoomed(1)} zoomWindow={{ startValue: 1, endValue: 3 }} />)
    expect(chart.dispatchAction).toHaveBeenCalledWith({ type: 'dataZoom', startValue: 1, endValue: 3 })
    expect(chart.setOption).toHaveBeenCalledTimes(2)
  })

  it('never starts one under reduced motion, whatever was running', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
    const { rerender } = render(<EChart ariaLabel="test chart" option={lines(2)} />)
    vi.mocked(suspendEntrance).mockReturnValueOnce(180)
    rerender(<EChart ariaLabel="test chart" option={lines(3)} />)
    expect(startEntrance).not.toHaveBeenCalled()
  })
})
