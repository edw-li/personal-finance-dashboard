import { contour, ease, offset, type Pace } from './distance'
import type { Box, Mark, Scene, Series } from './scene'

/** A comparison shares one x coordinate. Independent histories and small multiples
 * get their own pace. Sample only the geometry that made it through legend and zoom. */
export function drawLines(scene: Scene, series: Series[], independent: boolean) {
  const lines = series.filter(s => s.line && s.model.subType === 'line')
  const grids = new Map<number, Series[]>()
  for (const item of lines) {
    const index = item.model.option.xAxisIndex ?? 0
    const group = grids.get(index) ?? []
    group.push(item)
    grids.set(index, group)
  }
  let gridIndex = 0
  for (const group of grids.values()) {
    const box = group[0].model.coordinateSystem?.getArea?.()
    if (!box || !Number.isFinite(box.width) || !Number.isFinite(box.height) || box.width <= 0) continue
    const delay = offset(gridIndex++, grids.size, 125, 22)
    const data = group.filter(s => !s.model.option.silent && !s.model.option.step && s.model.option.lineStyle?.width !== 0)
    // Silent cost/uncertainty fills must stay glued to the trace they describe.
    const together = independent ? null : contour(data.map(s => s.line!.shape.points), box.x, box.x + box.width)
    let rank = 0
    for (const item of group) {
      const { line, area, model, markers } = item
      if (!line) continue
      const visible = data.includes(item)
      const solo = independent && visible
      const at = solo ? contour([line.shape.points], box.x, box.x + box.width) : together
      const stagger = visible ? offset(rank++, data.length, 135, 48) : 0
      const start = delay + (solo ? stagger : 0)
      // Lengthen each trace by 20% while keeping the original start offsets.
      const duration = grids.size > 1 ? 516 : 600
      if ((model.option.step || model.option.smooth) && !area) {
        // A vertical step has length but no x-distance. Let the renderer
        // trace its own stroke so even that part is drawn progressively.
        const onset = start + offset(group.indexOf(item), group.length, 120, 35)
        scene.stroke(line, onset, duration)
        model.getData().eachItemGraphicEl(mark => scene.fade(mark, onset + duration - 55, 85))
        scene.fade(markers, onset + duration - 55, 85)
        continue
      }
      if (!at) {
        scene.fade(item.group, start, 240)
        scene.fade(markers, start, 240)
        continue
      }
      // Valuation vs cost, a benchmark or a projected scenario should never
      // get ahead by a month. Stagger their opacity while sharing one tip.
      if (!solo && visible && data.length > 1) {
        scene.fade(line, start + stagger / 2, 115)
        scene.fade(area, start + stagger / 2, 115)
      }
      trace(scene, item, box, start, duration, at)
    }
  }
}

function trace(scene: Scene, { line, area, model, markers }: Series, box: Box, start: number, duration: number, at: Pace) {
  const bounds = { x: box.x - 4, y: box.y - 8, width: box.width + 8, height: box.height + 16 }
  if (line) scene.reveal(line, bounds, start, duration, at)
  if (line) scene.labels(line, start + duration - 60)
  if (area) scene.reveal(area, bounds, start, duration, at)
  // A provisional dot or a category marker appears as the tip reaches it.
  const arrive = (mark: Mark) => {
    if (!Number.isFinite(mark.x)) return
    let lo = 0, hi = 1
    for (let i = 0; i < 9; i++) {
      const mid = (lo + hi) / 2
      if (at(ease(mid)) < mark.x) lo = mid
      else hi = mid
    }
    scene.fade(mark, Math.max(0, start + duration * hi - 35), 85)
  }
  // So does a marker pinned to the trace (the latest value's dot on the Overview's trend). It is
  // the markPoint component's drawing, not the series', so without this it sat finished at the
  // end of an empty plot while the line was still on its way to it.
  markers?.children().forEach(arrive)
  const data = model.getData()
  if (data.count() > 600) return
  data.eachItemGraphicEl(arrive)
}
