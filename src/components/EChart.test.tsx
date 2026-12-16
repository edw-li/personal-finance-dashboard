import { useMemo, useState } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EChartsOption } from '../charts/echarts'
import { DARK, LIGHT } from '../theme/tokens'

interface FakeChartLike {
  handlers: Record<string, (params?: unknown) => void>
  setOption: ReturnType<typeof vi.fn>
  getDataURL: ReturnType<typeof vi.fn>
  getOption: ReturnType<typeof vi.fn>
  dispatchAction: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
  resize: ReturnType<typeof vi.fn>
  getWidth: ReturnType<typeof vi.fn>
  getHeight: ReturnType<typeof vi.fn>
}

// House law keeps real echarts out of jsdom (no canvas). The engine is stubbed at the
// module boundary with exactly what EChart's effects call; handler capture lets the
// event-mirror tests fire chart events without a canvas.
vi.mock('../charts/echarts', () => {
  class FakeChart {
    handlers: Record<string, (params?: unknown) => void> = {}
    // echarts sets `group` on the instance; connect() then links every chart wearing it.
    group = ''
    setOption = vi.fn()
    dispose = vi.fn()
    resize = vi.fn()
    dispatchAction = vi.fn()
    // jsdom's container is 0×0, so a fake answering 0 is a chart already at its element's size.
    getWidth = vi.fn(() => 0)
    getHeight = vi.fn(() => 0)
    getDataURL = vi.fn(() => 'data:image/png;base64,PNG')
    getOption = vi.fn(() => ({ dataZoom: [{ startValue: 3, endValue: 9 }] }))
    on(event: string, handler: (params?: unknown) => void) {
      this.handlers[event] = handler
    }
  }
  const instances: FakeChart[] = []
  // The real name scheme, duplicated here so the fake registrar answers like the module it
  // stands in for; a constant return would let a version-0 name reach init() under any
  // version and the assertions below could not tell them apart.
  const themeName = (v: number) => (v === 0 ? 'finance' : `finance-${v}`)
  return {
    echarts: {
      init: vi.fn(() => {
        const chart = new FakeChart()
        instances.push(chart)
        return chart
      }),
      connect: vi.fn(),
    },
    // The theme bridge: the real pair registers an echarts theme and hands back its name.
    // Registration itself is charts/theme.test.ts's subject; here the NAME is what EChart
    // consumes, so the fake derives it from the version exactly as the real one does and
    // the tests below assert the ARGUMENTS (which palette, which version) as well.
    registerThemeVersion: vi.fn((_resolved: 'dark' | 'light', version: number) =>
      themeName(version),
    ),
    themeName,
    __instances: instances,
  }
})
// Identity pass-through: quiesceRipples is reduced-motion armor, not this file's subject.
// MOTION comes through as the real block — charts/theme.ts spreads it into every built
// theme, so a mock that omitted it would spread `undefined` and break registration.
vi.mock('../charts/motion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../charts/motion')>()),
  quiesceRipples: (option: unknown) => option,
}))

import { grid, monthAxis } from '../charts/grammar'
import EChart from './EChart'
import * as chartsModule from '../charts/echarts'
import ThemeProvider, { useTheme } from './shell/ThemeProvider'

const instances = (chartsModule as unknown as { __instances: FakeChartLike[] }).__instances

function lastChart(): FakeChartLike {
  return instances[instances.length - 1]
}

const OPTION = {} as EChartsOption

describe('uncontrolled interaction retention', () => {
  it('lets a legend transition finish on the page echo but repaints changed figures', () => {
    const option: EChartsOption = { legend: { selected: {} }, series: [{ type: 'bar', name: 'Assets', data: [3] }] }
    const onLegendChange = vi.fn()
    const { rerender } = render(<EChart option={option} ariaLabel="History" onLegendChange={onLegendChange} />)
    const chart = lastChart()
    const selected = { Assets: false }
    chart.handlers.legendselectchanged({ selected })
    const next = { ...option, legend: { selected } }
    rerender(<EChart option={next} ariaLabel="History" onLegendChange={onLegendChange} />)
    expect(chart.setOption).toHaveBeenCalledTimes(1)
    chart.handlers.legendselectchanged({ selected: { Assets: true } })
    rerender(<EChart option={{ legend: { selected: { Assets: true } }, series: [{ type: 'bar', name: 'Assets', data: [4] }] }}
      ariaLabel="History" onLegendChange={onLegendChange} />)
    expect(chart.setOption).toHaveBeenCalledTimes(2)
  })

  it('keeps legend and manual zoom on a data refresh while honoring a new page range', () => {
    const option: EChartsOption = { legend: {}, xAxis: { type: 'category', data: ['a', 'b', 'c'] }, dataZoom: [{ type: 'inside', startValue: 0 }], series: [{ type: 'line', name: 'Assets', data: [1, 2, 3] }] }
    const { rerender } = render(<EChart option={option} ariaLabel="Retained chart" />)
    const chart = lastChart()
    chart.handlers.legendselectchanged({ selected: { Assets: false } })
    chart.handlers.datazoom()
    rerender(<EChart option={{ ...option, series: [{ type: 'line', name: 'Assets', data: [2, 3, 4] }] }} ariaLabel="Retained chart" />)
    expect(chart.setOption.mock.calls.at(-1)?.[0]).toMatchObject({ legend: [{ selected: { Assets: false } }], dataZoom: [{ startValue: 3, endValue: 9 }] })
    rerender(<EChart option={{ ...option, legend: { selected: { Assets: true } }, dataZoom: [{ type: 'inside', startValue: 1 }] }} ariaLabel="Retained chart" />)
    expect(chart.setOption.mock.calls.at(-1)?.[0]).toMatchObject({ legend: [{ selected: { Assets: true } }], dataZoom: [{ startValue: 1 }] })
  })
})

// The browser fires a ResizeObserver's callback the moment observe() is called; these are
// the captured callbacks, so a test can fire that notification itself.
let resizeNotify: (() => void)[] = []

beforeEach(() => {
  resizeNotify = []
  // jsdom has no ResizeObserver; the wrapper observes its container on mount.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) { resizeNotify.push(cb) }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  instances.length = 0
  // ThemeProvider seeds itself from localStorage — a light-theme case must not leak into
  // the file's other tests, which all assume the dark default.
  localStorage.clear()
})

describe('EChart aria facade', () => {
  it('renders role="img" + the label when ariaLabel is given', () => {
    const { container } = render(
      <EChart option={OPTION} ariaLabel="Line chart of net worth at every monthly snapshot" />,
    )
    const div = container.firstElementChild as HTMLElement
    expect(div.getAttribute('role')).toBe('img')
    expect(div.getAttribute('aria-label')).toBe(
      'Line chart of net worth at every monthly snapshot',
    )
  })

  // The label is REQUIRED since the chart grammar (spec §14, F11): a nameless mount is a
  // compile error, not a review note, so `role="img"` no longer has to hedge against an
  // unnamed image. The @ts-expect-error IS the assertion — if the prop ever goes back to
  // optional, tsc fails on the now-unused directive; the runtime half pins the role as
  // unconditional (it was `undefined` while the prop was optional).
  it('requires the label at the compiler and paints role="img" unconditionally', () => {
    const { container } = render(
      // @ts-expect-error ariaLabel is required — every chart names what it shows.
      <EChart option={OPTION} />,
    )
    const div = container.firstElementChild as HTMLElement
    expect(div.getAttribute('role')).toBe('img')
  })
})

describe('EChart event mirrors', () => {
  it('hands legendselectchanged a COPY of the name→shown map', () => {
    const onLegendChange = vi.fn()
    render(<EChart ariaLabel="test chart" option={OPTION} onLegendChange={onLegendChange} />)
    const selected = { 'Net pay': false, '4% rule': true }
    lastChart().handlers['legendselectchanged']({ name: 'Net pay', selected })
    expect(onLegendChange).toHaveBeenCalledWith({ 'Net pay': false, '4% rule': true })
    // Copied, not aliased: echarts mutates its own map on the next toggle.
    expect(onLegendChange.mock.calls[0][0]).not.toBe(selected)
  })

  it('reads the resolved index window off the option on datazoom', () => {
    const onDataZoom = vi.fn()
    render(<EChart ariaLabel="test chart" option={OPTION} onDataZoom={onDataZoom} />)
    lastChart().handlers['datazoom']()
    expect(onDataZoom).toHaveBeenCalledWith({ startValue: 3, endValue: 9 })
  })

  it('stays silent when the option carries no numeric window', () => {
    const onDataZoom = vi.fn()
    render(<EChart ariaLabel="test chart" option={OPTION} onDataZoom={onDataZoom} />)
    lastChart().getOption.mockReturnValue({ dataZoom: [{}] })
    lastChart().handlers['datazoom']()
    expect(onDataZoom).not.toHaveBeenCalled()
  })

  it('always fires the LATEST handler without rebinding (the ref pattern)', () => {
    const first = vi.fn()
    const second = vi.fn()
    const { rerender } = render(<EChart
      ariaLabel="test chart"
      option={OPTION}
      onLegendChange={first}
    />)
    rerender(<EChart ariaLabel="test chart" option={OPTION} onLegendChange={second} />)
    lastChart().handlers['legendselectchanged']({ selected: { A: false } })
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledWith({ A: false })
  })
})

// jsdom's matchMedia reports matches: false, so the REDUCED_MOTION path is idle here and
// the only thing that can force `animation: false` is the new prop.
describe('EChart animateEntrance (2026-08-27 spec §1)', () => {
  it('animateEntrance={false} suppresses the ENTRANCE only — update animation survives', () => {
    render(<EChart
      ariaLabel="test chart"
      option={{ series: [] } as EChartsOption}
      animateEntrance={false}
    />)
    const chart = instances[0]
    const [option] = chart.setOption.mock.calls[0] as [Record<string, unknown>]
    expect(option.animationDuration).toBe(0)
    expect('animation' in option).toBe(false)
  })

  it('a cached paint restates the rule on every SERIES, not just the root', () => {
    render(<EChart
      ariaLabel="test chart"
      option={{ series: [{ type: 'line', data: [1] }, { type: 'pie', data: [] }] } as EChartsOption}
      animateEntrance={false}
    />)
    const [option] = lastChart().setOption.mock.calls[0] as [
      { series: { animationDuration?: number }[] },
    ]
    // buildTheme's per-type blocks are merged INTO each series and out-rank the root key
    // (charts/motion.ssr.test.ts proves it against the engine), so a root-only 0 would let
    // line/pie/sankey/treemap replay their 450ms entrance on every cached revisit.
    expect(option.series.map((s) => s.animationDuration)).toEqual([0, 0])
  })

  // The cut-off sankey (charts/motion.ts, unclipSankeyEntrance): a 0ms FIRST render of a sankey leaves
  // echarts' entrance-wipe clip stuck, so the paint that creates the sankey turns its animation off —
  // and only that paint, so the next data change still morphs.
  it('a cached first paint of a sankey paints it with no animation — once, never the other series', () => {
    const flow = (value: number) => ({
      series: [
        { type: 'sankey', data: [{ name: 'a' }, { name: 'b' }], links: [{ source: 'a', target: 'b', value }] },
        { type: 'line', data: [1] },
      ],
    }) as EChartsOption
    const { rerender } = render(<EChart ariaLabel="test chart" option={flow(1)} animateEntrance={false} />)
    const chart = lastChart()
    const series = (call: number) =>
      (chart.setOption.mock.calls[call] as [{ series: { animation?: boolean }[] }])[0].series.map((s) => s.animation)
    expect(series(0)).toEqual([false, undefined])
    rerender(<EChart ariaLabel="test chart" option={flow(2)} animateEntrance={false} />)
    expect(series(1)).toEqual([undefined, undefined])
  })

  it('animateEntrance defaults on (no forced animation flag)', () => {
    render(<EChart ariaLabel="test chart" option={{ series: [] } as EChartsOption} />)
    const chart = lastChart()
    const [option] = chart.setOption.mock.calls[0] as [Record<string, unknown>]
    expect('animation' in option).toBe(false)
  })
})

describe('zoomWindow fast path', () => {
  const series = [{ type: 'line', data: [1, 2, 3] }]

  it('a zoom-only option change dispatches an animated dataZoom instead of rebuilding', () => {
    const { rerender } = render(
      <EChart
        ariaLabel="test chart"
        option={{ series, dataZoom: [{ type: 'inside', startValue: 3 }] } as EChartsOption}
        zoomWindow={{ startValue: 3, endValue: 9 }}
      />,
    )
    const chart = instances[0]
    expect(chart.setOption).toHaveBeenCalledTimes(1)
    rerender(
      <EChart
        ariaLabel="test chart"
        option={{ series, dataZoom: [{ type: 'inside', startValue: 5 }] } as EChartsOption}
        zoomWindow={{ startValue: 5, endValue: 9 }}
      />,
    )
    expect(chart.setOption).toHaveBeenCalledTimes(1) // never rebuilt
    expect(chart.dispatchAction).toHaveBeenCalledWith({
      type: 'dataZoom',
      startValue: 5,
      endValue: 9,
    })
  })

  it('an echoed window equal to the chart state settles as a no-op (ctrl+wheel mirror)', () => {
    const { rerender } = render(
      <EChart
        ariaLabel="test chart"
        option={{ series, dataZoom: [{ type: 'inside', startValue: 3 }] } as EChartsOption}
        zoomWindow={{ startValue: 3, endValue: 9 }}
      />,
    )
    const chart = instances[0]
    rerender(
      <EChart
        ariaLabel="test chart"
        option={
          { series, dataZoom: [{ type: 'inside', startValue: 3, endValue: 9 }] } as EChartsOption
        }
        zoomWindow={{ startValue: 3, endValue: 9 }}
      />,
    )
    expect(chart.setOption).toHaveBeenCalledTimes(1)
    expect(chart.dispatchAction).not.toHaveBeenCalled()
  })

  it('a data change takes the full notMerge path even with zoomWindow set', () => {
    const { rerender } = render(
      <EChart
        ariaLabel="test chart"
        option={
          {
            series: [{ type: 'line', data: [1] }],
            dataZoom: [{ type: 'inside', startValue: 0 }],
          } as EChartsOption
        }
        zoomWindow={{ startValue: 0, endValue: 9 }}
      />,
    )
    const chart = instances[0]
    rerender(
      <EChart
        ariaLabel="test chart"
        option={
          {
            series: [{ type: 'line', data: [1, 2] }],
            dataZoom: [{ type: 'inside', startValue: 0 }],
          } as EChartsOption
        }
        zoomWindow={{ startValue: 0, endValue: 9 }}
      />,
    )
    expect(chart.setOption).toHaveBeenCalledTimes(2)
    expect(chart.dispatchAction).not.toHaveBeenCalled()
  })

  // The fingerprint carries `__reduced` for exactly this: under reduce the applied option
  // holds `animation: false`, and the fast path is gated on `!reducedMotion`. A live
  // reduce → no-preference flip therefore ARRIVES at a re-enabled fast path with an
  // otherwise-unchanged option — without `__reduced` it would settle as a no-op (the chart
  // already sits at the window) and the animation-less option would stay painted.
  it('a live reduce → no-preference flip rebuilds instead of riding the zoom fast path', () => {
    let listeners: (() => void)[] = []
    const media = {
      matches: true,
      addEventListener: (_: string, cb: () => void) => { listeners.push(cb) },
      removeEventListener: (_: string, cb: () => void) => { listeners = listeners.filter((l) => l !== cb) },
    }
    vi.stubGlobal('matchMedia', () => media)
    const option = { series, dataZoom: [{ type: 'inside', startValue: 3 }] } as EChartsOption
    render(<EChart
      ariaLabel="test chart"
      option={option}
      zoomWindow={{ startValue: 3, endValue: 9 }}
    />)
    const chart = instances[0]
    expect((chart.setOption.mock.calls[0] as [Record<string, unknown>])[0].animation).toBe(false)
    // Same option object, same window — only the OS preference moves.
    act(() => { media.matches = false; listeners.forEach((l) => l()) })
    expect(chart.setOption).toHaveBeenCalledTimes(2)
    expect('animation' in (chart.setOption.mock.calls[1] as [Record<string, unknown>])[0]).toBe(false)
    expect(chart.dispatchAction).not.toHaveBeenCalled()
  })

  // 2026-09-23 spec §C4, review round 1: the portfolio's weekly axis picks its label stride from
  // the window it shows, so a chip changes the axis's label SET along with the window. The set is
  // left out of the fingerprint and merged after the zoom action — the chip still morphs.
  describe('axis label sets that follow the window', () => {
    const axis = (customValues: number[]) => ({
      type: 'category',
      data: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'],
      axisLabel: { customValues, hideOverlap: true },
    })

    it('ride the fast path: the zoom action, then the new set merged onto the live chart', () => {
      const { rerender } = render(
        <EChart
          ariaLabel="test chart"
          option={{ series, xAxis: axis([0, 3, 6, 9]), dataZoom: [{ type: 'inside', startValue: 0 }] } as EChartsOption}
          zoomWindow={{ startValue: 0, endValue: 9 }}
        />,
      )
      const chart = instances[0]
      expect(chart.setOption).toHaveBeenCalledTimes(1)
      rerender(
        <EChart
          ariaLabel="test chart"
          option={{ series, xAxis: axis([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]), dataZoom: [{ type: 'inside', startValue: 5 }] } as EChartsOption}
          zoomWindow={{ startValue: 5, endValue: 9 }}
        />,
      )
      expect(chart.dispatchAction).toHaveBeenCalledWith({ type: 'dataZoom', startValue: 5, endValue: 9 })
      // Merged, never a notMerge rebuild: the morph the action started keeps running.
      expect(chart.setOption).toHaveBeenCalledTimes(2)
      expect(chart.setOption.mock.calls[1]).toEqual([
        { xAxis: [{ axisLabel: { customValues: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] } }] },
      ])
    })

    it('merge nothing when the set is unchanged, and still rebuild for any other axis change', () => {
      const { rerender } = render(
        <EChart
          ariaLabel="test chart"
          option={{ series, xAxis: axis([0, 3, 6, 9]), dataZoom: [{ type: 'inside', startValue: 0 }] } as EChartsOption}
          zoomWindow={{ startValue: 0, endValue: 9 }}
        />,
      )
      const chart = instances[0]
      rerender(
        <EChart
          ariaLabel="test chart"
          option={{ series, xAxis: axis([0, 3, 6, 9]), dataZoom: [{ type: 'inside', startValue: 5 }] } as EChartsOption}
          zoomWindow={{ startValue: 5, endValue: 9 }}
        />,
      )
      expect(chart.dispatchAction).toHaveBeenCalledTimes(1)
      expect(chart.setOption).toHaveBeenCalledTimes(1)
      rerender(
        <EChart
          ariaLabel="test chart"
          option={{ series, xAxis: { ...axis([0, 3, 6, 9]), data: ['z', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'] }, dataZoom: [{ type: 'inside', startValue: 5 }] } as EChartsOption}
          zoomWindow={{ startValue: 5, endValue: 9 }}
        />,
      )
      expect(chart.setOption).toHaveBeenCalledTimes(2)
      expect(chart.setOption.mock.calls[1][1]).toEqual({ notMerge: true })
    })

    // After lane CS's merge (both reviewers): under reduce a drag's echo rides the fast path, and
    // a drag moves the window — so the weekly axis's label set moves with it. The echo must still
    // merge that set alone: a notMerge rebuild would recreate the inside zoom under the pointer
    // and end the pan after its first step.
    it('under reduce, a drag echo that changes the set merges only customValues — no rebuild, the pan keeps going', () => {
      vi.stubGlobal('matchMedia', () => ({ matches: true }))
      const dragged = (customValues: number[], startValue: number, endValue?: number) =>
        ({
          series,
          xAxis: axis(customValues),
          dataZoom: [{ type: 'inside', startValue, ...(endValue === undefined ? {} : { endValue }) }],
        }) as EChartsOption
      const { rerender } = render(
        <EChart ariaLabel="test chart" option={dragged([3, 6, 9], 3)} zoomWindow={{ startValue: 3, endValue: 9 }} onDataZoom={() => {}} />,
      )
      const chart = instances[0]
      expect(chart.setOption).toHaveBeenCalledTimes(1)
      // The user drags: the engine sits at 2–8 now, and the page mirrors that window back in,
      // with the label set that window takes.
      chart.getOption.mockReturnValue({ dataZoom: [{ startValue: 2, endValue: 8 }] })
      act(() => chart.handlers.datazoom())
      rerender(
        <EChart ariaLabel="test chart" option={dragged([2, 4, 6, 8], 2, 8)} zoomWindow={{ startValue: 2, endValue: 8 }} onDataZoom={() => {}} />,
      )
      expect(chart.setOption).toHaveBeenCalledTimes(2)
      expect(chart.setOption.mock.calls[1]).toEqual([{ xAxis: [{ axisLabel: { customValues: [2, 4, 6, 8] } }] }])
      expect(chart.dispatchAction).not.toHaveBeenCalled() // the engine is already there
    })
  })

  // The 2026-09-23 code review (2): a manual drag echoes back through the page (datazoom → page
  // state → an option identical apart from its window). Under reduce the fast path stood aside,
  // so that echo rebuilt the chart with notMerge — recreating the inside zoom under the user's
  // pointer, and the pan died after its first step (the real-data browser check, 1Y dragged
  // toward 2023). The echo settles as a no-op in both motion modes now.
  it('under reduce, a manual drag’s echo leaves the chart alone, so the pan keeps going', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const { rerender } = render(
      <EChart
        ariaLabel="test chart"
        option={{ series, dataZoom: [{ type: 'inside', startValue: 3 }] } as EChartsOption}
        zoomWindow={{ startValue: 3, endValue: 9 }}
        onDataZoom={() => {}}
      />,
    )
    const chart = instances[0]
    expect(chart.setOption).toHaveBeenCalledTimes(1)
    // The user drags: the engine sits at 2–8 now, and the page mirrors that window back in.
    chart.getOption.mockReturnValue({ dataZoom: [{ startValue: 2, endValue: 8 }] })
    act(() => chart.handlers.datazoom())
    rerender(
      <EChart
        ariaLabel="test chart"
        option={{ series, dataZoom: [{ type: 'inside', startValue: 2, endValue: 8 }] } as EChartsOption}
        zoomWindow={{ startValue: 2, endValue: 8 }}
        onDataZoom={() => {}}
      />,
    )
    expect(chart.setOption).toHaveBeenCalledTimes(1) // never rebuilt under the drag
    expect(chart.dispatchAction).not.toHaveBeenCalled()
  })

  // The code-quality re-review: on the echo, the window the datazoom mirror last read already
  // proves the engine sits at the target, so the fast path reads nothing back. getOption()
  // deep-clones the whole option, and every chart in a connected group paid that on every step
  // of a drag.
  it.each([
    ['full motion', false],
    ['reduced motion', true],
  ])('settles a drag’s echo without reading the engine again (%s)', (_label, reduce) => {
    vi.stubGlobal('matchMedia', () => ({ matches: reduce }))
    const zoomed = (startValue: number, endValue?: number) =>
      ({ series, dataZoom: [{ type: 'inside', startValue, ...(endValue === undefined ? {} : { endValue }) }] }) as EChartsOption
    const { rerender } = render(
      <EChart ariaLabel="test chart" option={zoomed(3)} zoomWindow={{ startValue: 3, endValue: 9 }} onDataZoom={() => {}} />,
    )
    const chart = instances[0]
    chart.getOption.mockReturnValue({ dataZoom: [{ startValue: 2, endValue: 8 }] })
    act(() => chart.handlers.datazoom()) // the mirror's one read per zoom event
    const reads = chart.getOption.mock.calls.length
    rerender(
      <EChart ariaLabel="test chart" option={zoomed(2, 8)} zoomWindow={{ startValue: 2, endValue: 8 }} onDataZoom={() => {}} />,
    )
    expect(chart.getOption).toHaveBeenCalledTimes(reads)
    expect(chart.setOption).toHaveBeenCalledTimes(1)
    expect(chart.dispatchAction).not.toHaveBeenCalled()
  })

  it('under reduce, a real window change (a range chip) still snaps by rebuilding', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const { rerender } = render(
      <EChart
        ariaLabel="test chart"
        option={{ series, dataZoom: [{ type: 'inside', startValue: 3 }] } as EChartsOption}
        zoomWindow={{ startValue: 3, endValue: 9 }}
      />,
    )
    const chart = instances[0]
    rerender(
      <EChart
        ariaLabel="test chart"
        option={{ series, dataZoom: [{ type: 'inside', startValue: 5 }] } as EChartsOption}
        zoomWindow={{ startValue: 5, endValue: 9 }}
      />,
    )
    expect(chart.setOption).toHaveBeenCalledTimes(2)
    expect((chart.setOption.mock.calls[1] as [Record<string, unknown>])[0].animation).toBe(false)
    expect(chart.dispatchAction).not.toHaveBeenCalled()
  })

  it('without zoomWindow, a zoom-only change still rebuilds (opt-in contract)', () => {
    const { rerender } = render(
      <EChart
        ariaLabel="test chart"
        option={{ series, dataZoom: [{ type: 'inside', startValue: 3 }] } as EChartsOption}
      />,
    )
    const chart = instances[0]
    rerender(
      <EChart
        ariaLabel="test chart"
        option={{ series, dataZoom: [{ type: 'inside', startValue: 5 }] } as EChartsOption}
      />,
    )
    expect(chart.setOption).toHaveBeenCalledTimes(2)
    expect(chart.dispatchAction).not.toHaveBeenCalled()
  })
})

describe('EChart — theme bridge', () => {
  const init = vi.mocked(chartsModule.echarts.init)
  const registerThemeVersion = vi.mocked(chartsModule.registerThemeVersion)
  // ONE object across every render on purpose. A fresh literal per render would re-run the
  // option effect on identity alone, and the "was the rebuilt chart repainted?" assertion
  // below would pass even with the theme deps dropped — pages useMemo their options, so
  // stable identity across a palette switch is the real-world case.
  const THEMED: EChartsOption = {
    series: [{ type: 'bar', itemStyle: { color: DARK.positive } }],
  }

  it('re-initializes on a palette change: versioned name, one repaint, handlers rebound', async () => {
    localStorage.clear()
    init.mockClear()
    const onClick = vi.fn()
    function Harness() {
      const { setTheme } = useTheme()
      return (
        <>
          <button onClick={() => setTheme('light')}>go light</button>
          <EChart ariaLabel="test chart" option={THEMED} onClick={onClick} />
        </>
      )
    }
    render(
      <ThemeProvider>
        <Harness />
      </ThemeProvider>,
    )
    expect(init).toHaveBeenCalledTimes(1)
    expect(init.mock.calls[0][1]).toBe('finance')
    expect(registerThemeVersion).toHaveBeenCalledWith('dark', 0)
    const first = lastChart()

    act(() => screen.getByText('go light').click())
    await waitFor(() => expect(init).toHaveBeenCalledTimes(2))
    // Palette AND version, not just the resulting name: registering DARK under
    // 'finance-1' would hand the light card dark axis lines and init() would not notice.
    expect(registerThemeVersion).toHaveBeenCalledWith('light', 1)
    expect(init.mock.calls[1][1]).toBe('finance-1')

    const second = lastChart()
    expect(second).not.toBe(first)
    // A fresh echarts instance holds NO option, so the rebuilt chart must be repainted in
    // the same commit — this is what fails if `resolved`/`themeVersion` leave the option
    // effect's deps (count 0: blank canvas after every theme switch).
    expect(second.setOption).toHaveBeenCalledTimes(1)
    const applied = second.setOption.mock.calls[0][0] as {
      series: { itemStyle: { color: string } }[]
    }
    expect(applied.series[0].itemStyle.color).toBe(LIGHT.positive)
    // Listeners live on the disposed instance, so the new one binds its own full set...
    expect(Object.keys(second.handlers).sort()).toEqual([
      'click',
      'datazoom',
      'globalout',
      'legendselectchanged',
      'mouseout',
      'mouseover',
      'updateAxisPointer',
    ])
    // ...and they reach the current props, not a closure captured before the rebuild.
    second.handlers['click']({ name: 'Cash' })
    expect(onClick).toHaveBeenCalledWith({ name: 'Cash' })
  })

  // Registration is unconditional, so version 0 registers too — and under a persisted light
  // theme it must register LIGHT. Painting that user dark axis lines and near-white legend
  // text on a white card is the bug this case exists to prevent.
  it('registers the resolved palette at version 0 when that palette is light', () => {
    localStorage.setItem('finance.theme', 'light')
    render(
      <ThemeProvider>
        <EChart ariaLabel="test chart" option={{ series: [] }} />
      </ThemeProvider>,
    )
    expect(registerThemeVersion).toHaveBeenCalledWith('light', 0)
  })

  it('recolors dark token hexes in the option under the light theme', async () => {
    localStorage.setItem('finance.theme', 'light')
    render(
      <ThemeProvider>
        <EChart
          ariaLabel="test chart"
          option={{ series: [{ type: 'bar', itemStyle: { color: DARK.positive } }] }}
        />
      </ThemeProvider>,
    )
    const instance = lastChart()
    await waitFor(() => expect(instance.setOption).toHaveBeenCalled())
    const applied = instance.setOption.mock.calls.at(-1)?.[0] as {
      series: { itemStyle: { color: string } }[]
    }
    expect(applied.series[0].itemStyle.color).toBe(LIGHT.positive)
  })

  it('leaves the option untouched under the dark theme (dark is the identity)', () => {
    render(
      <ThemeProvider>
        <EChart
          ariaLabel="test chart"
          option={{ series: [{ type: 'bar', itemStyle: { color: DARK.positive } }] }}
        />
      </ThemeProvider>,
    )
    const applied = lastChart().setOption.mock.calls.at(-1)?.[0] as {
      series: { itemStyle: { color: string } }[]
    }
    expect(applied.series[0].itemStyle.color).toBe(DARK.positive)
  })
})

describe('EChart — group, decals, live reduced motion (chart grammar)', () => {
  const connect = () => vi.mocked((chartsModule.echarts as unknown as { connect: (g: string) => void }).connect)

  it('sets chart.group and connects on every init — the theme re-init included', async () => {
    function Harness() {
      const { setTheme } = useTheme()
      return (
        <>
          <button onClick={() => setTheme('light')}>go light</button>
          <EChart ariaLabel="test chart" option={OPTION} group="net-worth" />
        </>
      )
    }
    render(<ThemeProvider><Harness /></ThemeProvider>)
    expect((lastChart() as unknown as { group: string }).group).toBe('net-worth')
    expect(connect()).toHaveBeenCalledWith('net-worth')
    act(() => screen.getByText('go light').click())
    await waitFor(() => expect(connect()).toHaveBeenCalledTimes(2))
    expect((lastChart() as unknown as { group: string }).group).toBe('net-worth')
  })

  it('a group change re-points the LIVE instance instead of re-initializing it', () => {
    const init = vi.mocked(chartsModule.echarts.init)
    const { rerender } = render(<EChart ariaLabel="test chart" option={OPTION} group="spending" />)
    const chart = lastChart()
    const inits = init.mock.calls.length
    // Spending's drill (SpendingPage:497) and its trend compare toggle (:664) both flip the
    // group; disposing there throws away the canvas the bar → pie universalTransition needs.
    rerender(<EChart ariaLabel="test chart" option={OPTION} />)
    expect(chart.dispose).not.toHaveBeenCalled()
    expect(init.mock.calls.length).toBe(inits)
    expect((chart as unknown as { group: string }).group).toBe('')
    rerender(<EChart ariaLabel="test chart" option={OPTION} group="spending" />)
    expect(lastChart()).toBe(chart)
    expect((chart as unknown as { group: string }).group).toBe('spending')
  })

  it('does not connect a chart without a group', () => {
    render(<EChart ariaLabel="test chart" option={OPTION} />)
    expect(connect()).not.toHaveBeenCalled()
  })

  it('merges the aria decal when Chart patterns is on, with echarts’ own label generation OFF', () => {
    localStorage.setItem('finance.chartDecals', 'on')
    render(<EChart option={{ series: [] } as EChartsOption} ariaLabel="Test" />)
    const [applied] = lastChart().setOption.mock.calls[0] as [Record<string, unknown>]
    expect(applied.aria).toEqual({ enabled: true, label: { enabled: false }, decal: { show: true } })
    localStorage.clear()
    cleanup()
    render(<EChart ariaLabel="test chart" option={{ series: [] } as EChartsOption} />)
    expect('aria' in (lastChart().setOption.mock.calls[0] as [Record<string, unknown>])[0]).toBe(false)
  })

  it('under reduce every series is stilled, not just the root option', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    render(<EChart
      ariaLabel="test chart"
      option={{ series: [{ type: 'treemap', data: [] }] } as EChartsOption}
    />)
    const [applied] = lastChart().setOption.mock.calls[0] as [{ series: { animation?: boolean }[] }]
    // treemap's own defaultOption carries animation: true, which out-ranks the root flag —
    // the OS preference has to be restated on the series to be obeyed (motion.ssr.test.ts).
    expect(applied.series[0].animation).toBe(false)
  })

  it('re-applies animation: false when the OS preference flips while mounted', () => {
    let listeners: (() => void)[] = []
    const media = {
      matches: false,
      addEventListener: (_: string, cb: () => void) => { listeners.push(cb) },
      removeEventListener: (_: string, cb: () => void) => { listeners = listeners.filter((l) => l !== cb) },
    }
    vi.stubGlobal('matchMedia', () => media)
    render(<EChart ariaLabel="test chart" option={{ series: [] } as EChartsOption} />)
    const chart = lastChart()
    expect('animation' in (chart.setOption.mock.calls[0] as [Record<string, unknown>])[0]).toBe(false)
    act(() => { media.matches = true; listeners.forEach((l) => l()) })
    const last = chart.setOption.mock.calls.at(-1) as [Record<string, unknown>]
    expect(last[0].animation).toBe(false)
  })
})

// Code review 5: a chart whose labels depend on its width (the portfolio's weekly axis) reads the
// container's measured width from the same observer that refits the engine.
describe('EChart width signal', () => {
  it("reports the container's width on mount, before any observer delivery, and on every resize", () => {
    const measured = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1230)
    try {
      const onWidth = vi.fn()
      const { container } = render(<EChart ariaLabel="test chart" option={OPTION} onWidth={onWidth} />)
      // Code re-review 2: measured in the mount's commit, not a frame later by the observer.
      expect(onWidth.mock.calls).toEqual([[1230]])
      const box = container.querySelector('[aria-label="test chart"]') as HTMLElement
      Object.defineProperty(box, 'clientWidth', { configurable: true, value: 800 })
      resizeNotify.forEach((fire) => fire())
      expect(onWidth).toHaveBeenLastCalledWith(800)
    } finally {
      measured.mockRestore()
    }
  })
})

describe('EChart resize guard (spec §6)', () => {
  it('ignores the notification that only echoes the size the engine already holds', () => {
    render(<EChart ariaLabel="test chart" option={OPTION} />)
    resizeNotify.forEach((fire) => fire())
    // resize() mid-entrance restarts every animator from frame 0 — why entrances have never been seen.
    expect(lastChart().resize).not.toHaveBeenCalled()
  })
  it('resizes when the element and the engine disagree — without an engine animation on top of the CSS motion', () => {
    render(<EChart ariaLabel="test chart" option={OPTION} />)
    const chart = lastChart()
    chart.getWidth.mockReturnValue(800) // the element is still jsdom's 0-wide
    resizeNotify.forEach((fire) => fire())
    expect(chart.resize).toHaveBeenCalledTimes(1)
    // The dock's margin transition already moves the canvas per frame (2026-09-13 spec §2.2); an
    // ECharts update animation on each of those ~14 resizes would smear the series behind it.
    expect(chart.resize).toHaveBeenCalledWith({ animation: { duration: 0 } })
  })
})

describe('EChart first paint waits for visibility (spec §6)', () => {
  type IOEntry = { isIntersecting: boolean; intersectionRatio: number }
  let notify: ((entries: IOEntry[]) => void)[] = []
  let disconnects: ReturnType<typeof vi.fn>[] = []
  let armedWith: (IntersectionObserverInit | undefined)[] = []
  // jsdom has no IntersectionObserver, so only this describe has one — every other case in
  // the file keeps painting synchronously, which is the no-observer contract below.
  beforeEach(() => {
    notify = []
    disconnects = []
    armedWith = []
    vi.stubGlobal('IntersectionObserver', vi.fn((
      cb: (entries: IOEntry[]) => void,
      options?: IntersectionObserverInit,
    ) => {
      const disconnect = vi.fn()
      disconnects.push(disconnect)
      armedWith.push(options)
      return { observe: () => notify.push(cb), disconnect, unobserve: () => {} }
    }))
  })
  it('arms the observer at the 20% threshold the ratio gate reads', () => {
    render(<EChart ariaLabel="test chart" option={OPTION} />)
    // Without it the browser only reports the 0% crossing, so a card revealed slowly would
    // paint on its first stray pixel and the ratio gate would never see a second delivery.
    expect(armedWith[0]).toEqual({ threshold: 0.2 })
  })
  it('a paint that happens NOW drops the held one — no stale redraw on scroll-in', () => {
    const bars = (v: number) => ({ series: [{ type: 'bar', data: [v] }] }) as EChartsOption
    const { rerender } = render(<EChart ariaLabel="test chart" option={bars(1)} />)
    const chart = lastChart()
    expect(chart.setOption).not.toHaveBeenCalled() // held: the card is still below the fold
    // A cached scope flip paints straight away, and the held closure carries the OLD scope.
    rerender(<EChart ariaLabel="test chart" option={bars(2)} animateEntrance={false} />)
    expect(chart.setOption).toHaveBeenCalledTimes(1)
    notify.forEach((fire) => fire([{ isIntersecting: true, intersectionRatio: 1 }]))
    expect(chart.setOption).toHaveBeenCalledTimes(1)
    const [last] = chart.setOption.mock.calls.at(-1) as [{ series: { data: number[] }[] }]
    expect(last.series[0].data).toEqual([2])
  })
  it('holds the first animated paint until 20% of the canvas is on screen, once', () => {
    render(<EChart ariaLabel="test chart" option={{ series: [] } as EChartsOption} />)
    const chart = lastChart()
    expect(chart.setOption).not.toHaveBeenCalled()
    // isIntersecting alone is not the gate: a 5%-visible chart is reported as intersecting.
    notify.forEach((fire) => fire([{ isIntersecting: true, intersectionRatio: 0.05 }]))
    expect(chart.setOption).not.toHaveBeenCalled()
    notify.forEach((fire) => fire([{ isIntersecting: true, intersectionRatio: 0.6 }]))
    expect(chart.setOption).toHaveBeenCalledTimes(1)
    const [first] = chart.setOption.mock.calls[0] as [Record<string, unknown>]
    expect('animationDuration' in first).toBe(false)
    expect(disconnects[0]).toHaveBeenCalled() // one-shot: scrolling away never re-arms it
  })
  it('a cached paint never waits — it has no entrance to protect', () => {
    render(<EChart ariaLabel="test chart" option={{ series: [] } as EChartsOption} animateEntrance={false} />)
    const [only] = lastChart().setOption.mock.calls[0] as [Record<string, unknown>]
    expect(only.animationDuration).toBe(0)
  })
  // Code re-review 2: the Overview's weekly axis reads the card's width. Learned from the
  // observer's first delivery — a frame after the entrance had started — the rebuilt option
  // repainted the chart already-drawn and cut the entrance. Measured on mount, before the held
  // first paint, the page's option is already the right one when the card scrolls in.
  it('an option that reads the measured width paints once, at that width, as the entrance', () => {
    const measured = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1230)
    try {
      function Page() {
        const [width, setWidth] = useState<number | null>(null)
        const option = useMemo(
          () => ({ xAxis: { axisLabel: { customValues: width === null ? [] : [width] } }, series: [{ type: 'line', data: [1] }] }) as EChartsOption,
          [width],
        )
        return <EChart ariaLabel="test chart" option={option} onWidth={setWidth} />
      }
      render(<Page />)
      const chart = lastChart()
      act(() => notify.forEach((fire) => fire([{ isIntersecting: true, intersectionRatio: 1 }])))
      // The observer's own first delivery follows, carrying the width already reported.
      act(() => resizeNotify.forEach((fire) => fire()))
      expect(chart.setOption).toHaveBeenCalledTimes(1)
      const [only] = chart.setOption.mock.calls[0] as [{ xAxis: { axisLabel: { customValues: number[] } } }]
      expect(only.xAxis.axisLabel.customValues).toEqual([1230])
      expect('animationDuration' in only).toBe(false) // the entrance, whole
    } finally {
      measured.mockRestore()
    }
  })
  it('the entrance is the mount’s only one — the next paint is already-drawn', () => {
    const bars = (v: number) => ({ series: [{ type: 'bar', data: [v] }] }) as EChartsOption
    const { rerender } = render(<EChart ariaLabel="test chart" option={bars(1)} />)
    const chart = lastChart()
    notify.forEach((fire) => fire([{ isIntersecting: true, intersectionRatio: 1 }]))
    rerender(<EChart ariaLabel="test chart" option={bars(2)} />)
    const last = chart.setOption.mock.calls.at(-1) as [Record<string, unknown>]
    expect(last[0].animationDuration).toBe(0)
  })
  it('with no observer nothing waits, and a theme re-init repaints already-drawn', async () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    function Harness() {
      const { setTheme } = useTheme()
      return (<><button onClick={() => setTheme('light')}>go light</button><EChart ariaLabel="test chart" option={OPTION} /></>)
    }
    render(<ThemeProvider><Harness /></ThemeProvider>)
    const [first] = lastChart().setOption.mock.calls[0] as [Record<string, unknown>]
    expect('animationDuration' in first).toBe(false)
    act(() => screen.getByText('go light').click())
    await waitFor(() => expect(instances.length).toBe(2))
    const [after] = lastChart().setOption.mock.calls[0] as [Record<string, unknown>]
    expect(after.animationDuration).toBe(0)
  })
})

describe('EChart cursor and tooltip motion (spec §6)', () => {
  const bar = { series: [{ type: 'bar' }], tooltip: { formatter: () => 'x' } } as EChartsOption
  const applied = () => lastChart().setOption.mock.calls[0][0] as
    { series: { cursor?: string }[]; tooltip: { transitionDuration?: number; formatter?: unknown } }
  it('a chart with no onClick paints series that do not pretend to be clickable', () => {
    render(<EChart ariaLabel="test chart" option={bar} />)
    expect(applied().series[0].cursor).toBe('default')
  })
  it('an onClick leaves the pointer alone', () => {
    render(<EChart ariaLabel="test chart" option={bar} onClick={vi.fn()} />)
    expect(applied().series[0].cursor).toBeUndefined()
  })
  it('under reduce the tooltip snaps, keeping the page’s own formatter', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    render(<EChart ariaLabel="test chart" option={bar} />)
    // notMerge: a bare `tooltip: { transitionDuration: 0 }` would drop the formatter with it.
    expect(applied().tooltip.transitionDuration).toBe(0)
    expect(typeof applied().tooltip.formatter).toBe('function')
  })
})

// The expanded dialog sizes the chart from the dialog, not from window.innerHeight (spec §2.3):
// the card is a flex column and the host takes 100% of what the chrome leaves.
describe('EChart height', () => {
  it('a number is pixels', () => {
    const { container } = render(<EChart option={OPTION} ariaLabel="Sized chart" height={280} />)
    expect((container.firstElementChild as HTMLElement).style.height).toBe('280px')
  })
  it("'fill' hands the host to its flex parent — height: 100%", () => {
    const { container } = render(<EChart option={OPTION} ariaLabel="Filled chart" height="fill" />)
    expect((container.firstElementChild as HTMLElement).style.height).toBe('100%')
  })
})

// 2026-09-23 spec §C4: a builder cannot know pixels, so EChart fits month labels to its own
// measured width — before the paint, after a resize that changes the form, and after a zoom.
describe('EChart fits month labels to its width', () => {
  const YEAR = ['Oct 2025', 'Nov 2025', 'Dec 2025', 'Jan 2026', 'Feb 2026', 'Mar 2026', 'Apr 2026', 'May 2026', 'Jun 2026', 'Jul 2026', 'Aug 2026', 'Sep 2026']
  const monthOption = () =>
    ({ grid: grid(), xAxis: monthAxis(YEAR, { gap: true }), series: [{ type: 'bar', data: YEAR.map(() => 1) }] }) as unknown as EChartsOption
  type Fitted = { xAxis: { axisLabel: { formatter: (value: string, index: number) => string; interval?: unknown } } }
  type Patch = { xAxis: { axisLabel: { formatter: (value: string, index: number) => string; interval?: unknown } }[] }
  const zoomable = () => ({ ...monthOption(), dataZoom: [{ type: 'inside', startValue: 0 }] }) as EChartsOption
  let width = 0
  beforeEach(() => {
    width = 0
    // jsdom lays nothing out; the wrapper reads its host's clientWidth like a browser would.
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width })
  })
  afterEach(() => {
    delete (HTMLElement.prototype as unknown as { clientWidth?: number }).clientWidth
  })

  it('paints the form its measured width allows — the Overview card at 1280 gets the compact months', () => {
    width = 446
    render(<EChart ariaLabel="Recent spending" option={monthOption()} />)
    const applied = lastChart().setOption.mock.calls[0][0] as Fitted
    expect(applied.xAxis.axisLabel.formatter('Oct 2025', 0)).toBe("Oct '25")
    expect(applied.xAxis.axisLabel.formatter('Nov 2025', 1)).toBe('Nov')
    expect(applied.xAxis.axisLabel.interval).toBe(0)
  })

  it('refits when a resize changes the form, merging only the axis', () => {
    width = 446
    render(<EChart ariaLabel="Recent spending" option={monthOption()} />)
    const chart = lastChart()
    const painted = chart.setOption.mock.calls.length
    width = 900
    chart.getWidth.mockReturnValue(446) // the engine still holds the old size
    resizeNotify.forEach((fire) => fire())
    expect(chart.resize).toHaveBeenCalledTimes(1)
    expect(chart.setOption.mock.calls.length).toBe(painted + 1)
    const merged = chart.setOption.mock.calls.at(-1) as [Patch, unknown?]
    expect(merged[1]).toBeUndefined() // a merge, never a notMerge rebuild of the whole chart
    expect(merged[0].xAxis[0].axisLabel.formatter('Oct 2025', 0)).toBe('Oct 2025')
  })

  it('does not touch the option when a resize keeps the same form', () => {
    width = 446
    render(<EChart ariaLabel="Recent spending" option={monthOption()} />)
    const chart = lastChart()
    const painted = chart.setOption.mock.calls.length
    width = 450
    chart.getWidth.mockReturnValue(446)
    resizeNotify.forEach((fire) => fire())
    expect(chart.resize).toHaveBeenCalledTimes(1)
    expect(chart.setOption.mock.calls.length).toBe(painted)
  })

  it('refits after a zoom: fewer months on screen get the longer form', () => {
    width = 446
    // A chart that zooms (the Spending bars): the live window is what the labels fit.
    render(<EChart ariaLabel="Recent spending" option={{ ...monthOption(), dataZoom: [{ type: 'inside', startValue: 0 }] } as EChartsOption} />)
    const chart = lastChart()
    // The fake answers getOption with the window 3…9: seven months, 50 px each.
    act(() => chart.handlers.datazoom())
    const merged = chart.setOption.mock.calls.at(-1) as [Patch]
    expect(merged[0].xAxis[0].axisLabel.formatter('Jan 2026', 0)).toBe("Jan '26")
  })

  // Code-quality review (2026-09-23 spec §C4): the refit reads the engine once per zoom event and
  // never on a resize frame, merges ONLY the label formatter and interval (so another lane's
  // merge-updated axisLabel keys survive), and does nothing on a chart with no month axis.
  it('reads the live window once per zoom event, and never on a resize', () => {
    width = 446
    render(<EChart ariaLabel="Monthly entries" option={zoomable()} />)
    const chart = lastChart()
    const reads = chart.getOption.mock.calls.length
    act(() => chart.handlers.datazoom())
    expect(chart.getOption.mock.calls.length).toBe(reads + 1)
    width = 900
    chart.getWidth.mockReturnValue(446)
    resizeNotify.forEach((fire) => fire())
    expect(chart.getOption.mock.calls.length).toBe(reads + 1)
  })

  it('merges only the label formatter and interval of each month axis', () => {
    width = 446
    render(<EChart ariaLabel="Recent spending" option={monthOption()} />)
    const chart = lastChart()
    width = 900
    chart.getWidth.mockReturnValue(446)
    resizeNotify.forEach((fire) => fire())
    const [payload] = chart.setOption.mock.calls.at(-1) as [Patch]
    expect(Object.keys(payload)).toEqual(['xAxis'])
    expect(payload.xAxis).toHaveLength(1)
    expect(Object.keys(payload.xAxis[0])).toEqual(['axisLabel'])
    expect(Object.keys(payload.xAxis[0].axisLabel)).toEqual(['formatter', 'interval'])
  })

  it('does no refit work on a zoomable chart without a month axis', () => {
    width = 446
    const years = { grid: grid(), xAxis: monthAxis(['2023', '2024', '2025'], { gap: true }), dataZoom: [{ type: 'inside', startValue: 0 }], series: [{ type: 'bar', data: [1, 2, 3] }] } as unknown as EChartsOption
    render(<EChart ariaLabel="Yearly" option={years} />)
    const chart = lastChart()
    const painted = chart.setOption.mock.calls.length
    const reads = chart.getOption.mock.calls.length
    width = 900
    chart.getWidth.mockReturnValue(446)
    resizeNotify.forEach((fire) => fire())
    act(() => chart.handlers.datazoom())
    expect(chart.setOption.mock.calls.length).toBe(painted)
    // The one read is the zoom mirror's own (the page's onDataZoom); the refit adds none.
    expect(chart.getOption.mock.calls.length).toBe(reads + 1)
  })

  it('merges nothing when a zoom keeps the same label form', () => {
    width = 1400 // twelve months and seven both read in full
    render(<EChart ariaLabel="Monthly entries" option={zoomable()} />)
    const chart = lastChart()
    const painted = chart.setOption.mock.calls.length
    act(() => chart.handlers.datazoom())
    expect(chart.setOption.mock.calls.length).toBe(painted)
  })

  // Review item 12: the zoom fast path (an animated dataZoom ACTION instead of a rebuild) and
  // the refit must agree: the engine answers the action with a datazoom event, and the refit
  // follows the window the action moved to, on that event and on the next resize.
  it('follows the window the zoom fast path moves to', () => {
    width = 446
    const at = (startValue: number) =>
      ({ ...monthOption(), dataZoom: [{ type: 'inside', startValue }] }) as EChartsOption
    const { rerender } = render(<EChart ariaLabel="Monthly entries" option={at(0)} zoomWindow={{ startValue: 0, endValue: 11 }} />)
    const chart = lastChart()
    chart.getOption.mockReturnValue({ dataZoom: [{ startValue: 0, endValue: 11 }] })
    const painted = chart.setOption.mock.calls.length
    rerender(<EChart ariaLabel="Monthly entries" option={at(6)} zoomWindow={{ startValue: 6, endValue: 11 }} />)
    expect(chart.dispatchAction).toHaveBeenCalledWith({ type: 'dataZoom', startValue: 6, endValue: 11 })
    expect(chart.setOption.mock.calls.length).toBe(painted) // the fast path never rebuilds
    // The engine's answer to the action: six months on screen, 58.7 px each, the full form.
    chart.getOption.mockReturnValue({ dataZoom: [{ startValue: 6, endValue: 11 }] })
    act(() => chart.handlers.datazoom())
    const [patch] = chart.setOption.mock.calls.at(-1) as [Patch]
    expect(patch.xAxis[0].axisLabel.formatter('Apr 2026', 0)).toBe('Apr 2026')
    // …and a resize afterwards fits that same window, without asking the engine again.
    const reads = chart.getOption.mock.calls.length
    width = 300
    chart.getWidth.mockReturnValue(446)
    resizeNotify.forEach((fire) => fire())
    expect(chart.getOption.mock.calls.length).toBe(reads)
    const [narrow] = chart.setOption.mock.calls.at(-1) as [Patch]
    expect(narrow.xAxis[0].axisLabel.formatter('Apr 2026', 0)).toBe("Apr '26")
  })

  it('leaves a chart it cannot measure exactly as the page built it', () => {
    render(<EChart ariaLabel="Recent spending" option={monthOption()} />)
    const applied = lastChart().setOption.mock.calls[0][0] as Fitted
    expect(applied.xAxis.axisLabel.formatter('Oct 2025', 0)).toBe('Oct 2025')
  })
})

// The readout's outlet (ChartCard `readout`): the engine's own axis-pointer event, held in a ref like the other
// handlers — it reports a column and never repaints.
describe('onAxisHover', () => {
  it("reports the x category under the engine's axis pointer, null when it leaves, and never repaints", () => {
    const onAxisHover = vi.fn()
    const { rerender } = render(<EChart option={OPTION} ariaLabel="Readout chart" onAxisHover={onAxisHover} />)
    const chart = lastChart()
    const painted = chart.setOption.mock.calls.length
    chart.handlers.updateAxisPointer({ axesInfo: [{ axisDim: 'y', axisIndex: 0, value: 120 }, { axisDim: 'x', axisIndex: 0, value: 3 }] })
    chart.handlers.updateAxisPointer({ axesInfo: [] })
    expect(onAxisHover.mock.calls).toEqual([[3], [null]])
    // A fresh handler each render is read through the ref: no rebinding, no repaint.
    const next = vi.fn()
    rerender(<EChart option={OPTION} ariaLabel="Readout chart" onAxisHover={next} />)
    chart.handlers.updateAxisPointer({ axesInfo: [{ axisDim: 'x', axisIndex: 0, value: 1 }] })
    expect(next).toHaveBeenCalledWith(1)
    expect(chart.setOption.mock.calls.length).toBe(painted)
    expect(instances).toHaveLength(1)
  })
})
