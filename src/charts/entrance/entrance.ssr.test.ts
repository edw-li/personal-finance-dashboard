// @vitest-environment node
// Drive real ECharts views at chosen instants, without a wall clock or a DOM.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SVGRenderer } from 'echarts/renderers'
import { echarts, type EChartsOption } from '../echarts'
import { canStage, finishEntrance, layoutOption, prepareScene, startEntrance, suspendEntrance } from './index'
import { drawings, type Chart, type Mark } from './scene'

echarts.use([SVGRenderer])
let chart: Chart
afterEach(() => {
  finishEntrance(chart)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  chart?.dispose()
})

function mount(option: EChartsOption, independent = false) {
  chart = echarts.init(null, undefined, { renderer: 'svg', ssr: true, width: 600, height: 320 })
  chart.setOption(layoutOption(option))
  const scene = prepareScene(chart, independent)
  const series = drawings(chart)
  return { scene, series }
}

const axes = {
  grid: { left: 10, top: 10, right: 10, bottom: 10 },
  xAxis: { type: 'category' as const, data: ['A', 'B', 'C'], boundaryGap: false },
  yAxis: { type: 'value' as const, min: -50, max: 100 },
}
const lines: EChartsOption = {
  ...axes,
  series: [
    { name: 'One', type: 'line', data: [1, 1, 90] },
    { name: 'Two', type: 'line', data: [1, 60, 60] },
  ],
}
const rect = (mark: Mark) => (mark.getClipPath() as InstanceType<typeof echarts.graphic.Rect>).shape
const opacity = (mark: Mark) => (mark as InstanceType<typeof echarts.graphic.Rect>).style.opacity

describe('entrance rendering against the installed engine', () => {
  it('finishes immediately on interaction, print, tab switch or a stopped renderer clock', () => {
    const { scene, series } = mount(lines)
    scene.clear()
    vi.useFakeTimers()
    const card = new EventTarget()
    const host = Object.assign(new EventTarget(), { closest: () => card })
    const doc = Object.assign(new EventTarget(), { hidden: false })
    const win = Object.assign(new EventTarget(), { setTimeout })
    vi.stubGlobal('window', win)
    vi.stubGlobal('document', doc)
    vi.spyOn(chart, 'getDom').mockReturnValue(host as unknown as HTMLElement)
    vi.spyOn(chart.getZr(), 'refreshImmediately').mockImplementation(() => {})
    const path = series[0].line!
    const finishers = [
      () => host.dispatchEvent(new Event('pointermove')),
      () => host.dispatchEvent(new Event('touchstart')),
      () => host.dispatchEvent(new Event('wheel')),
      () => card.dispatchEvent(new Event('focusin')),
      () => doc.dispatchEvent(new Event('visibilitychange')),
      () => win.dispatchEvent(new Event('beforeprint')),
      () => finishEntrance(chart),
      () => vi.advanceTimersByTime(1000),
    ]
    for (const finish of finishers) {
      startEntrance(chart, true)
      expect(path.getClipPath()).toBeTruthy()
      finish()
      expect(!!path.getClipPath(), finish.toString()).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    }
    doc.hidden = true
    startEntrance(chart, false)
    expect(path.getClipPath()).toBeFalsy()
  })

  // A second feed that lands just behind the first repaints the chart a few frames into its
  // entrance. The repaint is not the reader's doing, so the entrance carries on from where it was.
  it('carries a suspended entrance on from the same instant, on whatever the chart now shows', () => {
    const { scene, series } = mount(lines)
    const whole = scene.duration
    expect(whole).toBeGreaterThan(500)
    scene.clear()
    vi.useFakeTimers()
    const card = new EventTarget()
    const host = Object.assign(new EventTarget(), { closest: () => card })
    const win = Object.assign(new EventTarget(), { setTimeout })
    vi.stubGlobal('window', win)
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }))
    vi.spyOn(chart, 'getDom').mockReturnValue(host as unknown as HTMLElement)
    vi.spyOn(chart.getZr(), 'refreshImmediately').mockImplementation(() => {})
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000)

    // Nothing running: nothing to carry, and a repaint then is a still one.
    expect(suspendEntrance(chart)).toBeNull()

    startEntrance(chart, false)
    const width = () => rect(series[0].line!).width
    clock.mockReturnValue(1240)
    chart.getZr().animation.trigger('frame')
    const reached = width()
    expect(reached).toBeGreaterThan(0)

    // Suspended 240ms in: the masks are gone (the chart is free to repaint) and the time is kept.
    expect(suspendEntrance(chart)).toBe(240)
    expect(series[0].line!.getClipPath()).toBeFalsy()
    expect(suspendEntrance(chart)).toBeNull()

    // Carried on a moment later: the tip is where it was, not back at the start…
    clock.mockReturnValue(1245)
    startEntrance(chart, false, 240)
    expect(width()).toBe(reached)
    clock.mockReturnValue(1245 + 200)
    chart.getZr().animation.trigger('frame')
    expect(width()).toBeGreaterThan(reached)
    // …and ends on the original's schedule: 240ms were already spent before the repaint.
    clock.mockReturnValue(1245 + whole - 240 - 1)
    chart.getZr().animation.trigger('frame')
    expect(series[0].line!.getClipPath()).toBeTruthy()
    clock.mockReturnValue(1245 + whole - 240)
    chart.getZr().animation.trigger('frame')
    expect(series[0].line!.getClipPath()).toBeFalsy()
    expect(vi.getTimerCount()).toBe(0)

    // One that had all but ended has nothing left to play: the picture is simply whole.
    startEntrance(chart, false, 5000)
    expect(series[0].line!.getClipPath()).toBeFalsy()
    expect(suspendEntrance(chart)).toBeNull()
    // And one the reader ended, by pointing at the chart, stays ended for the repaint after it.
    startEntrance(chart, false)
    host.dispatchEvent(new Event('pointermove'))
    expect(suspendEntrance(chart)).toBeNull()
  })

  it('keeps comparison dates aligned and restores all geometry on early exit', () => {
    const { scene, series } = mount(lines)
    const [a, b] = series.map(s => s.line!)
    expect(canStage(chart, lines)).toBe(true)
    expect(canStage(chart, { ...lines, animation: false })).toBe(false)
    scene.draw(55)
    expect(opacity(a)).toBeGreaterThan(opacity(b)!)
    scene.draw(240)
    expect(rect(a).width).toBeGreaterThan(0)
    expect(rect(b).width).toBe(rect(a).width)
    scene.clear()
    scene.clear()
    expect(a.getClipPath()).toBeFalsy()
    expect(b.getClipPath()).toBeFalsy()
    expect(opacity(b)).toBe(1)
    expect(chart.getOption().series).toMatchObject([{ data: [1, 1, 90] }, { data: [1, 60, 60] }])
  })

  it('brings a marker pinned to the trace in as the tip reaches it, never ahead of the line', () => {
    const marked: EChartsOption = {
      ...axes,
      series: [{
        type: 'line', name: 'Net worth', symbol: 'none', data: [10, 40, 90],
        markPoint: { silent: true, symbol: 'circle', symbolSize: 10, label: { show: false }, data: [{ name: 'Latest', coord: [2, 90] }] },
      }],
    }
    const { scene, series } = mount(marked)
    const markers = series[0].markers!
    expect(markers).toBeTruthy()
    const dots: Mark[] = []
    markers.traverse(mark => { if (!mark.isGroup) dots.push(mark) })
    expect(dots.length).toBeGreaterThan(0)
    // The line has barely started: the dot at its far end is not there yet.
    scene.draw(60)
    for (const dot of dots) expect(opacity(dot)).toBe(0)
    scene.draw(scene.duration / 2)
    for (const dot of dots) expect(opacity(dot)).toBe(0)
    scene.draw(scene.duration)
    for (const dot of dots) expect(opacity(dot)).toBe(1)
    // An early exit leaves the marker as the engine drew it.
    scene.draw(60)
    scene.clear()
    for (const dot of dots) expect(opacity(dot) ?? 1).toBe(1)
  })

  it('holds the dashed bridge to a live quote back until the trace has arrived', () => {
    const live: EChartsOption = {
      ...axes,
      series: [
        { type: 'line', name: 'Value', symbol: 'none', data: [10, 40, null] },
        {
          type: 'effectScatter', name: 'Live', data: [['C', 60]],
          markLine: {
            silent: true, symbol: 'none', label: { show: false }, lineStyle: { type: 'dashed', width: 2 },
            data: [[{ coord: ['B', 40] }, { coord: ['C', 60] }]],
          },
        },
      ],
    }
    const { scene, series } = mount(live)
    const connectors = series.find(s => s.model.subType === 'effectScatter')!.connectors!
    expect(connectors).toBeTruthy()
    const dashes: Mark[] = []
    connectors.traverse(mark => { if (!mark.isGroup && (mark as { style?: unknown }).style) dashes.push(mark) })
    expect(dashes.length).toBeGreaterThan(0)
    scene.draw(60)
    for (const dash of dashes) expect(opacity(dash)).toBe(0)
    scene.draw(scene.duration)
    for (const dash of dashes) expect(opacity(dash) ?? 1).toBe(1)
    scene.draw(60)
    scene.clear()
    for (const dash of dashes) expect(opacity(dash) ?? 1).toBe(1)
  })

  it('gives independent paths separate starts and ignores legend-hidden series', () => {
    const { scene, series } = mount(lines, true)
    scene.draw(32)
    expect(rect(series[0].line!).width).toBeGreaterThan(0)
    expect(rect(series[1].line!).width).toBe(0)
    scene.clear()
    chart.setOption({ legend: { selected: { One: false } } })
    const next = prepareScene(chart, true)
    next.draw(32)
    expect(drawings(chart)).toHaveLength(1)
    expect(rect(drawings(chart)[0].line!).width).toBeGreaterThan(0)
    next.clear()
  })

  // The performance chart's shape: a jagged valuation over its wash, a flat cost line, a
  // benchmark between them. Behind one shared front they are paced by their average length, so
  // the jagged one runs fast wherever it is steeper than the others; on its own, each tip
  // covers its own rendered path at the eased pace, whatever the path does on the way.
  it('traces each independent line at one pace along its own rendered length, the wash with it', () => {
    const weeks = Array.from({ length: 40 }, (_, i) => `W${i}`)
    // Calm for its first half, volatile for its second: steep only where the other two are not.
    const jagged = weeks.map((_, i) => 40 + i + (i % 2 ? 1 : -1) * (i < 20 ? 2 : 30))
    const option: EChartsOption = {
      grid: axes.grid,
      xAxis: { type: 'category', data: weeks, boundaryGap: false },
      yAxis: { type: 'value', min: 0, max: 120 },
      series: [
        { name: 'Value', type: 'line', symbol: 'none', areaStyle: { opacity: 0.12 }, data: jagged },
        { name: 'Cost', type: 'line', symbol: 'none', data: weeks.map((_, i) => 40 + i * 0.5) },
        { name: 'Benchmark', type: 'line', symbol: 'none', data: weeks.map((_, i) => 40 + i + (i % 3) * 4) },
      ],
    }
    /** How far along its own path a line's tip is, 0…1, at one instant of the scene. */
    const travelled = (line: Mark) => {
      const { points } = (line as unknown as { shape: { points: ArrayLike<number> } }).shape
      const mask = rect(line)
      const tip = mask.x + mask.width
      let total = 0, reached = 0
      for (let i = 2; i < points.length; i += 2) {
        const [x0, y0, x1, y1] = [points[i - 2], points[i - 1], points[i], points[i + 1]]
        const length = Math.hypot(x1 - x0, y1 - y0)
        total += length
        reached += length * Math.min(1, Math.max(0, (tip - x0) / (x1 - x0)))
      }
      return reached / total
    }
    const eased = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - 4 * (1 - t) ** 3)
    const instants = [90, 180, 270, 330, 420, 510]

    const together = mount(option)
    const shared = instants.map(ms => { together.scene.draw(ms); return travelled(together.series[0].line!) })
    // One front for three lines: the jagged one is off its own pace by several percent of its length.
    expect(Math.max(...shared.map((at, i) => Math.abs(at - eased(instants[i] / 600))))).toBeGreaterThan(0.03)
    together.scene.clear()
    chart.dispose()

    const { scene, series } = mount(option, true)
    expect(scene.duration).toBe(696)
    series.forEach(({ line, area }, index) => {
      for (const ms of instants) {
        scene.draw(index * 48 + ms)
        // Each on its own path, 48ms after the line before it.
        expect(travelled(line!)).toBeCloseTo(eased(ms / 600), 6)
        if (area) expect(rect(area).width).toBe(rect(line!).width)
      }
    })
    // Mid-flight the three tips stand at three different dates: none waits for another.
    scene.draw(300)
    const tips = series.map(({ line }) => rect(line!).width)
    expect(new Set(tips.map(width => Math.round(width))).size).toBe(3)
    scene.clear()
  })

  it('draws step changes vertically and restores the original stroke on cancel', () => {
    const { scene, series } = mount({ ...axes, series: { type: 'line', step: 'end', data: [2, 70, 2] } })
    const line = series[0].line as unknown as InstanceType<typeof echarts.graphic.Polyline>
    scene.draw(150)
    expect(line.style.strokePercent).toBeCloseTo(0.0625)
    scene.draw(300)
    expect(line.style.strokePercent).toBeCloseTo(0.5)
    scene.draw(450)
    expect(line.style.strokePercent).toBeCloseTo(0.9375)
    scene.clear()
    expect(line.style.strokePercent).toBe(1)
  })

  it('draws each independent trace in 600 ms without stretching the 48 ms stagger', () => {
    const series = ['A', 'B', 'C'].map(name => ({
      type: 'line' as const, name, symbol: 'none', data: [20, 20, 20],
    }))
    const { scene, series: drawn } = mount({ ...axes, series }, true)
    expect(scene.duration).toBe(696)
    const box = drawn[0].model.coordinateSystem!.getArea!()
    drawn.forEach(({ line }, index) => {
      scene.draw(index * 48 + 150)
      const mask = rect(line!)
      expect((mask.x + mask.width - box.x) / box.width).toBeCloseTo(0.0625, 4)
    })
    scene.clear()
  })

  it('paces the six-band net worth rise and its end label over 700 ms', () => {
    const assets = Array.from({ length: 6 }, () => ({
      type: 'line' as const, stack: 'assets', areaStyle: {}, symbol: 'none', data: [10, 12, 15],
    }))
    const { scene, series } = mount({ ...axes, series: [
      ...assets, { type: 'line', symbol: 'none', data: [60, 72, 90], endLabel: { show: true } },
    ] })
    expect(scene.duration).toBeCloseTo(700)
    const front = (series[0].area!.getClipPath() as InstanceType<typeof echarts.graphic.Polygon>).shape.points
    scene.draw(0)
    const zero = front[0][1]
    const total = zero - series[5].area!.shape.points[1]
    scene.draw(175)
    expect((zero - front[0][1]) / total).toBeCloseTo(0.08131, 4)
    scene.draw(350)
    expect((zero - front[0][1]) / total).toBeCloseTo(0.65183, 4)
    scene.clear()
  })

  it('keeps a common rising front, grows debt downward and brings in the total last', () => {
    const { scene, series } = mount({ ...axes, series: [
      { type: 'line', stack: 'assets', areaStyle: {}, data: [15, 30, 40] },
      { type: 'line', stack: 'assets', areaStyle: {}, data: [30, 15, 12] },
      { type: 'line', areaStyle: {}, data: [-15, -8, -12] },
      { type: 'line', data: [30, 37, 40] },
    ] })
    const edge = (i: number) => (series[i].area!.getClipPath() as InstanceType<typeof echarts.graphic.Polygon>).shape.points[0][1]
    scene.draw(0)
    const zero = edge(0)
    scene.draw(115)
    expect(edge(0)).toBeLessThan(zero)
    expect(edge(0)).toBeGreaterThan(series[0].area!.shape.points[1])
    expect(edge(0)).toBe(edge(1))
    expect(edge(2)).toBeGreaterThan(zero)
    expect(opacity(series[3].line!)).toBe(0)
    scene.draw(scene.duration)
    expect(edge(0)).toBeCloseTo(series[1].area!.shape.points[1])
    expect(opacity(series[3].line!)).toBe(1)
    scene.clear()
    expect(series.every(s => !s.area?.getClipPath())).toBe(true)
  })

  it('does not clip away a negative owner folded back across a positive balance', () => {
    const { scene, series } = mount({ ...axes, series: [
      { type: 'line', stack: 'owner', stackStrategy: 'all', areaStyle: {}, data: [15, 30, 40] },
      { type: 'line', stack: 'owner', stackStrategy: 'all', areaStyle: {}, data: [-10, 15, -12] },
    ] })
    scene.draw(55)
    expect(series[1].area!.getClipPath()).toBeFalsy()
    expect(opacity(series[0].area!)).toBeGreaterThan(opacity(series[1].area!)!)
    scene.clear()
  })

  it.each([false, true])('joins signed stack segments on both sides of zero (horizontal %s)', horizontal => {
    const { scene, series } = mount({ ...axes, ...(horizontal && { xAxis: axes.yAxis, yAxis: axes.xAxis }), series: [
      { type: 'bar', stack: 'spend', data: [40, -20, null] },
      { type: 'bar', stack: 'spend', data: [30, -18, 0] },
    ] })
    const size = (i: number, j: number) => rect(series[i].model.getData().getItemGraphicEl(j)!)[horizontal ? 'width' : 'height']
    scene.draw(80)
    for (const i of [0, 1]) {
      expect(size(0, i)).toBeGreaterThan(0)
      expect(size(1, i)).toBe(0)
    }
    scene.draw(245)
    expect(size(1, 0)).toBeGreaterThan(0)
    const filled = size(0, 0)
    scene.draw(scene.duration)
    expect(size(0, 0)).toBe(filled)
    scene.clear()
  })

  it('starts both sides of a diverging bar together, even when the leading series has gaps', () => {
    const { scene, series } = mount({ ...axes, series: [
      { type: 'bar', stack: 'spend', data: [null, -20, 30] },
      { type: 'bar', stack: 'spend', data: [null, 20, 25] },
    ] })
    scene.draw(120)
    const heights = series.map(s => rect(s.model.getData().getItemGraphicEl(1)!).height)
    expect(heights[0]).toBeGreaterThan(0)
    expect(heights[0]).toBeCloseTo(heights[1])
    scene.clear()
  })

  it('uses the original sine curve for a spending ribbon, its destination and label', () => {
    const { scene, series: [s] } = mount({ series: {
      type: 'sankey', layoutIterations: 0, orient: 'horizontal', label: { show: true },
      data: [{ name: 'Pay' }, { name: 'Saved' }],
      links: [{ source: 'Pay', target: 'Saved', value: 10 }],
    } })
    const ribbon = s.model.getData('edge').getItemGraphicEl(0)!
    const destination = s.model.getData().getItemGraphicEl(1)!
    const label = destination.getTextContent()!
    expect(scene.duration).toBe(385)
    scene.draw(85) // A quarter of a single 340 ms stage, on a straight path.
    const quarter = rect(ribbon).width
    scene.draw(295 + 75 / 4)
    expect(opacity(destination)).toBeCloseTo(0.14645, 4)
    scene.draw(295 + 90 / 4)
    expect(opacity(label)).toBeCloseTo(0.14645, 4)
    scene.draw(340)
    expect(quarter / rect(ribbon).width).toBeCloseTo(0.14645, 4)
    scene.clear()
    expect(ribbon.getClipPath()).toBeFalsy()
    expect(opacity(label)).toBe(1)
  })

  it('keeps the three-stage paycheck and its staggered destinations within 665 ms', () => {
    const { scene, series: [s] } = mount({ series: {
      type: 'sankey', layoutIterations: 0, orient: 'horizontal',
      data: ['Gross', 'Taxable', 'After tax', 'Roth', 'ESPP', 'Net'].map(name => ({ name })),
      links: [
        { source: 'Gross', target: 'Taxable', value: 20 },
        { source: 'Taxable', target: 'After tax', value: 20 },
        { source: 'After tax', target: 'Roth', value: 2 },
        { source: 'After tax', target: 'ESPP', value: 3 },
        { source: 'After tax', target: 'Net', value: 15 },
      ],
    } })
    expect(scene.duration).toBe(665)
    const edge = (i: number) => rect(s.model.getData('edge').getItemGraphicEl(i)!).width
    scene.draw(185)
    expect(edge(0)).toBeGreaterThan(0)
    expect(edge(1)).toBe(0)
    scene.draw(200)
    expect(edge(1)).toBeGreaterThan(0)
    scene.draw(410)
    expect(edge(2)).toBeGreaterThan(0)
    expect(edge(4)).toBe(0)
    scene.clear()
  })

  it('waits for the parent flow, including merged sources, and frees the full Sankey viewport', () => {
    const { scene, series: [s] } = mount({ series: {
      type: 'sankey', layoutIterations: 0, orient: 'horizontal',
      data: ['A', 'B', 'Gross', 'Tax', 'Net'].map(name => ({ name })),
      links: [
        { source: 'A', target: 'Gross', value: 8 }, { source: 'B', target: 'Gross', value: 2 },
        { source: 'Gross', target: 'Tax', value: 3 }, { source: 'Gross', target: 'Net', value: 7 },
      ],
    } })
    const edge = (i: number) => s.model.getData('edge').getItemGraphicEl(i)!
    const net = s.model.getData().getItemGraphicEl(4)!
    expect(s.group.getClipPath()).toBeFalsy()
    scene.draw(100)
    expect(rect(edge(0)).width).toBeGreaterThan(rect(edge(1)).width)
    expect(rect(edge(2)).width).toBe(0)
    expect(opacity(net)).toBe(0)
    scene.draw(375)
    expect(rect(edge(2)).width).toBeGreaterThan(rect(edge(3)).width)
    // Two stages, including the 33ms sibling offset and the final label.
    expect(scene.duration).toBe(633)
    scene.clear()
    expect(edge(0).getClipPath()).toBeFalsy()
    expect(opacity(net)).toBe(1)
  })

  it('sweeps slices in their own angular bounds, skipping zero-size wedges', () => {
    const { scene, series: [s] } = mount({ series: { type: 'pie', data: [3, 0, 7] } })
    const slice = (i: number) => s.model.getData().getItemGraphicEl(i)!
    const arc = (i: number) => {
      const shape = (slice(i).getClipPath() as InstanceType<typeof echarts.graphic.Sector>).shape
      return shape.endAngle - shape.startAngle
    }
    scene.draw(85)
    expect(arc(0)).toBeGreaterThan(0)
    expect(slice(1).getClipPath()).toBeFalsy()
    expect(arc(2)).toBe(0)
    scene.clear()
    expect(slice(2).getClipPath()).toBeFalsy()
  })
})
