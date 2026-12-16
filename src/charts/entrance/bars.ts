import { echarts } from '../echarts'
import { layerProgress, offset, stackTime } from './distance'
import type { Scene, Series } from './scene'

type Rect = InstanceType<typeof echarts.graphic.Rect>
type Segment = { bar: Rect; length: number; mask: Rect }
type Lane = { vertical: boolean; start: number; segments: Segment[] }

export function drawBars(scene: Scene, series: Series[]) {
  const bars = series.filter(({ model }) => model.subType === 'bar' && model.option.itemStyle?.color !== 'transparent')
  if (bars.reduce((sum, s) => sum + s.model.getData().count(), 0) > 800) return
  // Stagger distinct bars, not the first nonempty segment on each side of
  // zero. A refund and a purchase in the same column start together.
  const stacks = bars.map(({ model }) => model.option.stack ?? model.seriesIndex)
  const order = [...new Set(stacks)]
  const lanes = new Map<string, Lane>()
  bars.forEach(({ model }, indexInSeries) => {
    const axis = model.coordinateSystem?.getBaseAxis?.()
    if (!axis) return
    const vertical = axis.isHorizontal()
    const data = model.getData()
    const stack = stacks[indexInSeries]
    const stagger = offset(order.indexOf(stack), order.length, 65, 30)
    data.eachItemGraphicEl((el, index) => {
      if (el.type !== 'rect' || el.ignore) return
      const bar = el as Rect
      const { x, y, width, height } = bar.shape
      const length = vertical ? height : width
      if (!length || ![x, y, width, height].every(Number.isFinite)) return
      // A stack can grow both ways from zero. Never count a refund toward
      // another segment's positive height or an invisible waterfall baseline.
      const key = [stack, vertical, vertical ? x : y, Math.sign(length)].join(':')
      let lane = lanes.get(key)
      if (!lane) {
        const start = offset(index, data.count(), 110, 18) + stagger
        lane = { vertical, start, segments: [] }
        lanes.set(key, lane)
      }
      const mask = new echarts.graphic.Rect({
        shape: vertical ? { x: x - 3, y, width: width + 6, height: 0 } : { x, y: y - 3, height: height + 6, width: 0 },
      })
      if (scene.clip(el, mask)) lane.segments.push({ bar, mask, length })
    })
  })
  for (const { vertical, start, segments } of lanes.values()) {
    const count = segments.length
    if (!count) continue
    const span = count === 1 ? 320 : 255
    const delay = (i: number) => offset(i, count, 195, 75)
    segments.forEach(({ bar }, i) => scene.labels(bar, start + delay(i) + span - 55))
    // Ease each contribution, then spend the combined distance from the base
    // outward. Adjacent segments always touch, even if one dwarfs its neighbor.
    const duration = delay(count - 1) + span
    scene.timeline(start + duration, ms => {
      const local = stackTime(ms - start, duration)
      let remaining = 0
      for (let i = 0; i < count; i++) {
        remaining += Math.abs(segments[i].length) * layerProgress((local - delay(i)) / span)
      }
      for (const { bar, mask, length } of segments) {
        const size = Math.min(Math.abs(length), Math.max(0, remaining))
        if (vertical) {
          mask.shape.y = bar.shape.y - (length < 0 ? size : 0)
          mask.shape.height = size
        } else {
          mask.shape.x = bar.shape.x - (length < 0 ? size : 0)
          mask.shape.width = size
        }
        mask.dirtyShape()
        remaining -= Math.abs(length)
      }
    })
  }
}
