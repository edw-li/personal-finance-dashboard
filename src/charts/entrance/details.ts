import { echarts } from '../echarts'
import { offset } from './distance'
import type { Mark, Scene, Series } from './scene'

type Sector = InstanceType<typeof echarts.graphic.Sector>

export function drawSlices(scene: Scene, { model }: Series) {
  const data = model.getData()
  if (data.count() > 160) return
  const slices: Sector[] = []
  let total = 0
  data.eachItemGraphicEl(mark => {
    if (mark.type !== 'sector' || mark.ignore) return
    const sector = mark as Sector
    const { startAngle, endAngle } = sector.shape
    const angle = Math.abs(endAngle - startAngle)
    if (!Number.isFinite(angle) || !angle) return
    slices.push(sector)
    total += angle
  })
  let traveled = 0
  slices.forEach((sector, index) => {
    const { cx, cy, r, startAngle, endAngle, clockwise } = sector.shape
    const angle = endAngle - startAngle
    // Budget by angle and by count. A tiny holding still has a visible beat
    // and the largest holding has more distance to travel.
    const start = 315 * traveled / total + 90 * index / slices.length
    const duration = 150 + 315 * Math.abs(angle) / total
    traveled += Math.abs(angle)
    const mask = new echarts.graphic.Sector({
      shape: { cx, cy, r: r + 4, r0: 0, startAngle, endAngle: startAngle, clockwise },
    })
    if (!scene.clip(sector, mask)) return
    scene.tween(start, duration, t => mask.setShape({ endAngle: startAngle + t * angle }))
    scene.labels(sector, start + duration - 70)
  })
}

export function drawCells(scene: Scene, { model }: Series) {
  const data = model.getData()
  if (data.count() > 600) return
  if (model.subType === 'heatmap') {
    // Both the current and complete months share the same calendar columns.
    const box = model.coordinateSystem?.getArea?.()
    if (!box?.width) return
    data.eachItemGraphicEl(mark => {
      if (mark.type !== 'rect') return
      const { x } = (mark as InstanceType<typeof echarts.graphic.Rect>).shape
      if (Number.isFinite(x)) scene.fade(mark, 165 * Math.max(0, Math.min(1, (x - box.x) / box.width)), 195)
    })
  } else {
    // Treemap parents are background rectangles. Animate only the leaf tiles
    // and their captions, leaving the sector boundaries stable.
    const leaves: Mark[] = []
    data.eachItemGraphicEl(mark => { if (mark.isGroup) leaves.push(mark) })
    leaves.forEach((leaf, i) => {
      const start = offset(i, leaves.length, 165, 24)
      scene.fade(leaf, start, 205)
      leaf.traverse(child => scene.labels(child, start + 95))
    })
  }
}

export function drawPoints(scene: Scene, series: Series[], balances: boolean) {
  const end = scene.duration
  for (const { model, connectors } of series) {
    const kind = model.subType
    if (kind !== 'scatter' && kind !== 'effectScatter') continue
    // The dashed bridge from a trace's end to its live quote is a markLine, drawn outside the
    // series: left alone it hung finished at the far edge while the trace was still on its way.
    // It arrives just before the point it leads to.
    if (end) scene.fade(connectors, end - 120, 85)
    const data = model.getData()
    if (data.count() > 600) continue
    data.eachItemGraphicEl((mark, index) => {
      if (kind === 'effectScatter') {
        // Do not take over the live quote's own looping opacity animator.
        if (end) scene.appear(mark, end - 35)
      } else if (balances) {
        scene.fade(mark, end - 90, 85)
      } else {
        const start = offset(index, data.count(), 175, 22)
        scene.fade(mark, start + Math.max(0, end - 285), 135)
      }
    })
  }
}
