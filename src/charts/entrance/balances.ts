import { echarts } from '../echarts'
import { ease, layerProgress, offset, stackTime } from './distance'
import type { Path, Scene, Series } from './scene'

type Band = { item: Series; area: Path; change: number[] }

// Only balance compositions grow vertically. Projection ranges and portfolio
// cost bands are also stacked areas, but have to follow their line horizontally.
const balances = new Set(['assets', 'share', 'owner'])

export function balanceLayers(series: Series[]) {
  return series.filter(s => s.area && balances.has(s.model.option.stack ?? ''))
}

export function drawBalances(scene: Scene, series: Series[], stack: Series[]) {
  const debt = series.filter(s => s.area && !s.model.option.stack && s.model.option.areaStyle?.opacity !== 0)
  rise(scene, stack, 0, 230, true)
  rise(scene, debt, 65, 275, false)
  // Let the total settle on the composition, followed by provisional symbols.
  const finish = Math.max(340, scene.duration)
  for (const { line, area, model } of series) {
    if (line && !area) {
      scene.fade(line, finish - 135, 150)
      scene.labels(line, finish - 25)
      model.getData().eachItemGraphicEl(mark => scene.fade(mark, finish - 25, 85))
    }
  }
}

function rise(scene: Scene, stack: Series[], start: number, span: number, layered: boolean) {
  if (!stack.length) return
  const bands: Band[] = []
  const bounds = stack[0].area!.shape
  const baseline = bounds.stackedOnPoints
  if (!baseline || baseline.length < 4 || baseline.length > 4096) return
  let direction = 0
  let folded = false
  for (const item of stack) {
    const area = item.area!
    const { points, stackedOnPoints: lower } = area.shape
    if (!lower || lower.length !== baseline.length || points.length !== baseline.length) return
    const change = []
    for (let i = 1; i < points.length; i += 2) {
      const delta = points[i] - lower[i]
      // A month with no positive assets has a hole in every share series.
      change.push(Number.isFinite(delta) ? delta : 0)
      if (!Number.isFinite(delta) || Math.abs(delta) < 0.001) continue
      if (direction && direction !== Math.sign(delta)) folded = true
      direction = Math.sign(delta)
    }
    if (change.some(v => v !== 0)) bands.push({ item, area, change })
  }
  if (!bands.length) return
  const delay = (index: number) => offset(index, bands.length, 320, 105)
  // An owner's negative net can fold a stack back over itself. In that case,
  // show the actual bands in order without implying a different running total.
  if (folded) {
    bands.forEach(({ item }, i) => scene.fade(item.group, start + delay(i), span))
    return
  }

  // One moving boundary for the whole stack. Clipping the final marks keeps
  // the real baselines, hatching and thicknesses, even on an uneven contour.
  const front: number[][] = []
  const indices: number[] = []
  for (let i = 0; i < baseline.length; i += 2) {
    if (!Number.isFinite(baseline[i]) || !Number.isFinite(baseline[i + 1])) continue
    indices.push(i / 2)
    front.push([baseline[i], baseline[i + 1]])
  }
  if (front.length < 2) return
  const points = [...front, ...front.map(p => [...p]).reverse()]
  const masks: InstanceType<typeof echarts.graphic.Polygon>[] = []
  for (const { item, area } of bands) {
    for (const mark of [area, item.line]) {
      if (!mark) continue
      const mask = new echarts.graphic.Polygon({ shape: { points } })
      if (scene.clip(mark, mask)) masks.push(mask)
    }
  }
  const weights = bands.map(() => 0)
  const duration = delay(bands.length - 1) + span
  const progress = layered ? layerProgress : ease
  scene.timeline(start + duration, ms => {
    const time = layered ? stackTime(ms - start, duration) : ms - start
    for (let i = 0; i < bands.length; i++) weights[i] = progress((time - delay(i)) / span)
    for (let j = 0; j < indices.length; j++) {
      const sample = indices[j]
      let y = baseline[2 * sample + 1]
      for (let i = 0; i < bands.length; i++) y += weights[i] * bands[i].change[sample]
      front[j][1] = y
    }
    for (const mask of masks) mask.dirtyShape()
  })
}
