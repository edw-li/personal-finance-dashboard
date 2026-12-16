import type { EChartsOption } from '../echarts'
import { pinSeriesMotion, unclipSankeyEntrance } from '../motion'
import { drawings, Scene, type Chart, type Series } from './scene'
import { layerProgress } from './distance'
import { drawLines } from './lines'
import { balanceLayers, drawBalances } from './balances'
import { drawBars } from './bars'
import { drawFlow } from './flows'
import { drawCells, drawPoints, drawSlices } from './details'

const supported = new Set(['line', 'bar', 'sankey', 'pie', 'scatter', 'heatmap', 'treemap'])

// Consecutive Sankey stages keep their original speed and softer sine curve.
// Other families retain the pronounced easing and motion study durations.
const timing = {
  balances: { scale: 700 / 615 },   // six asset bands, debt, total and end label
  flow: { easing: layerProgress },
  bars: { scale: 575 / 515 },       // twelve columns with three segments each
  slices: { scale: 605 / 532.5 },   // 45%, 28%, 17%, 10%
  cells: { scale: 385 / 346.25 },   // twelve months
}

const active = new WeakMap<Chart, { stop: () => void; started: number }>()

export function finishEntrance(chart: Chart | null) {
  if (chart) active.get(chart)?.stop()
}

/** Whether the chart is still arriving. */
export function entranceRunning(chart: Chart | null) {
  return chart !== null && active.has(chart)
}

/** End a running entrance so the chart can be repainted or resized, and say how far in it was.
 * Nothing the reader did caused such a repaint (a feed that landed late, a refit), so the caller
 * hands the answer back to startEntrance and the new picture carries on from the same instant;
 * left at finishEntrance, the chart snapped to its finished state a few frames into its entrance.
 * null when no entrance was running: one the reader ended, by pointing or pressing, stays ended. */
export function suspendEntrance(chart: Chart | null): number | null {
  const running = chart ? active.get(chart) : undefined
  if (!running) return null
  const elapsed = performance.now() - running.started
  running.stop()
  return elapsed
}

export function canStage(chart: Chart, option: EChartsOption) {
  const series = Array.isArray(option.series) ? option.series : [option.series]
  return typeof chart.getZr === 'function' && chart.getWidth() > 0 && chart.getHeight() > 0 &&
    option.animation !== false && series.some(s => s?.type && s.animation !== false && supported.has(s.type))
}

/** Give the engine its final layout once. Subsequent zoom, legend and universal
 * transitions retain their own update durations. */
export function layoutOption(option: EChartsOption) {
  const still = { animationDuration: 0, animationDelay: 0 }
  return unclipSankeyEntrance(pinSeriesMotion({ ...option, ...still }, still))
}

// LineView independently starts a 200ms zoom even for a 0ms entrance.
// Settle that zoom before pacing each symbol or showing a cached result.
function settleSymbols({ model }: Series) {
  if (model.subType !== 'line') return
  model.getData().eachItemGraphicEl(mark => {
    mark.stopAnimation(undefined, true)
    mark.traverse(child => child.getTextContent()?.stopAnimation(undefined, true))
  })
}

export function settleStillLines(chart: Chart, option: EChartsOption) {
  const series = Array.isArray(option.series) ? option.series : [option.series]
  if (typeof chart.getZr !== 'function' || !series.some(s => s?.type === 'line')) return
  try {
    drawings(chart).forEach(settleSymbols)
  } catch {
    // Other renderers may not expose individual symbols.
  }
}

export function prepareScene(chart: Chart, independent: boolean) {
  const scene = new Scene()
  try {
    const series = drawings(chart).filter(s => s.model.subType === 'sankey' || s.model.option.animation !== false)
    for (const item of series) {
      switch (item.model.subType) {
        case 'line': settleSymbols(item); break
        case 'sankey': scene.sequence(timing.flow, part => drawFlow(part, item)); break
        case 'pie': scene.sequence(timing.slices, part => drawSlices(part, item)); break
        case 'heatmap':
        case 'treemap': scene.sequence(timing.cells, part => drawCells(part, item)); break
      }
    }
    if (series.some(s => s.model.subType === 'bar')) scene.sequence(timing.bars, part => drawBars(part, series))
    const layers = balanceLayers(series)
    if (layers.length) {
      scene.sequence(timing.balances, part => {
        drawBalances(part, series, layers)
        drawPoints(part, series, true)
      })
    } else {
      drawLines(scene, series, independent)
      drawPoints(scene, series, false)
    }
  } catch {
    // A new renderer or unsupported layout should cost an entrance, never a chart.
    scene.clear()
  }
  return scene
}

/** Reuse the renderer's frame loop; no React renders, layout reads or setOption
 * calls per frame. Pointer capture completes geometry before canvas hit testing.
 * `from` is how far into the entrance to begin: what suspendEntrance returned. */
export function startEntrance(chart: Chart, independent: boolean, from = 0) {
  finishEntrance(chart)
  if (document.hidden) return
  const scene = prepareScene(chart, independent)
  if (!scene.duration) return
  const zr = chart.getZr()
  if (from >= scene.duration) {
    // The entrance it carries on from had all but ended: show the picture whole.
    scene.clear()
    zr.refreshImmediately(true)
    return
  }
  const host = chart.getDom()
  const card = host.closest('.chart-card') ?? host
  const started = performance.now() - Math.max(0, from)
  const events = ['pointermove', 'pointerdown', 'touchstart', 'wheel'] as const
  const stop = () => {
    if (active.get(chart)?.stop !== stop) return
    active.delete(chart)
    clearTimeout(timer)
    zr.animation.off('frame', frame)
    chart.off('updated', stop)
    chart.off('highlight', stop)
    for (const event of events) host.removeEventListener(event, stop, { capture: true })
    card.removeEventListener('focusin', stop, { capture: true })
    card.removeEventListener('click', stop, { capture: true })
    document.removeEventListener('visibilitychange', stop)
    window.removeEventListener('beforeprint', stop)
    scene.clear()
    zr.refreshImmediately(true)
  }
  const frame = () => {
    const elapsed = performance.now() - started
    if (elapsed >= scene.duration) return stop()
    try { scene.draw(elapsed) } catch { stop() }
  }
  // Even an engine put to sleep during a tab switch must not retain a mask.
  const timer = window.setTimeout(stop, scene.duration - Math.max(0, from) + 100)
  active.set(chart, { stop, started })
  zr.animation.on('frame', frame)
  chart.on('updated', stop)
  chart.on('highlight', stop)
  for (const event of events) host.addEventListener(event, stop, { capture: true, passive: true })
  card.addEventListener('focusin', stop, true)
  card.addEventListener('click', stop, true)
  document.addEventListener('visibilitychange', stop)
  window.addEventListener('beforeprint', stop)
  frame()
  // setOption flushes a canvas synchronously. Replace that first frame before paint.
  zr.refreshImmediately(true)
}
