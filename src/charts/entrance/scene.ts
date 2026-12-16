import { echarts } from '../echarts'
import { ease, type Points } from './distance'

export type Chart = ReturnType<typeof echarts.init>
type Group = InstanceType<typeof echarts.graphic.Group>
export type Mark = Parameters<Group['add']>[0]
export type Box = { x: number; y: number; width: number; height: number }
export type Path = Mark & { shape: { points: Points; stackedOnPoints?: Points } }

/** The only bridge into ECharts' post-layout models. Keep private view fields
 * out of the option builders. Unsupported views simply keep their final paint. */
interface DrawnSeries {
  id: string
  seriesIndex: number
  subType: string
  option: {
    name?: string
    stack?: string
    xAxisIndex?: number
    silent?: boolean
    step?: boolean | string
    smooth?: boolean | number
    animation?: boolean
    lineStyle?: { width?: number; type?: string }
    areaStyle?: { opacity?: number }
    itemStyle?: { color?: unknown }
  }
  coordinateSystem?: {
    getArea?(): Box
    getBaseAxis?(): { isHorizontal(): boolean }
  }
  getData(type?: 'edge'): {
    count(): number
    getItemGraphicEl(index: number): Mark | undefined
    getRawDataItem(index: number): unknown
    eachItemGraphicEl(fn: (el: Mark, index: number) => void): void
  }
}

export interface Series {
  model: DrawnSeries
  group: Group
  line?: Path
  area?: Path
  /** The series' markPoint symbols. They are drawn by the markPoint component's view, outside
   *  the series' own group, so nothing that paces `group` reaches them. */
  markers?: Group
  /** The series' markLine lines (the dashed bridge to a live quote), drawn by the markLine
   *  component's view for the same reason. */
  connectors?: Group
}

interface MarkerView {
  markerGroupMap?: { get(seriesId: string): { group?: Group } | undefined }
}

interface Renderer {
  getModel(): { eachSeries(fn: (s: DrawnSeries) => void): void; getComponent?(mainType: string): unknown }
  getViewOfSeriesModel(series: DrawnSeries): { group?: Group } | undefined
  getViewOfComponentModel?(component: unknown): MarkerView | undefined
}

/** One marker view per kind serves every series; it keeps a drawing group per series id. Absent
 *  (no such marker in the option, or an engine that moved these fields) means no markers. */
function markerView(renderer: Renderer, kind: 'markPoint' | 'markLine'): MarkerView | undefined {
  try {
    const component = renderer.getModel().getComponent?.(kind)
    return component ? renderer.getViewOfComponentModel?.(component) : undefined
  } catch {
    return undefined
  }
}

export function drawings(chart: Chart): Series[] {
  const renderer = chart as unknown as Renderer
  const result: Series[] = []
  const points = markerView(renderer, 'markPoint')
  const lines = markerView(renderer, 'markLine')
  renderer.getModel().eachSeries(model => {
    const group = renderer.getViewOfSeriesModel(model)?.group
    if (!group || group.ignore) return
    const drawing: Series = { model, group }
    const markers = points?.markerGroupMap?.get(model.id)?.group
    if (markers && !markers.ignore) drawing.markers = markers
    const connectors = lines?.markerGroupMap?.get(model.id)?.group
    if (connectors && !connectors.ignore) drawing.connectors = connectors
    if (model.subType === 'line') {
      group.traverse(mark => {
        if (mark.type === 'ec-polyline') drawing.line = mark as Path
        if (mark.type === 'ec-polygon') drawing.area = mark as Path
      })
    }
    result.push(drawing)
  })
  return result
}

type Mask = Parameters<Mark['setClipPath']>[0]
type Paint = (progress: number) => void
type Timing = { scale?: number; easing?: typeof ease }

/** Only transient drawing properties are modified. Record cleanup at acquisition
 * so even a failure halfway through preparation leaves the real chart intact. */
export class Scene {
  private readonly frames: Paint[] = []
  private readonly cleanup: (() => void)[] = []
  duration = 0

  constructor(private readonly easing = ease) {}

  timeline(duration: number, draw: (ms: number) => void) {
    this.duration = Math.max(this.duration, duration)
    this.frames.push(draw)
  }

  /** Keep a family's timing local, including its dependent marks and labels. */
  sequence({ scale = 1, easing = this.easing }: Timing, schedule: (part: Scene) => void) {
    const part = new Scene(easing)
    this.cleanup.push(() => part.clear())
    schedule(part)
    if (part.duration) this.timeline(part.duration * scale, ms => part.draw(ms / scale))
  }

  tween(start: number, duration: number, paint: Paint) {
    let last = -1
    this.timeline(start + duration, time => {
      const fraction = this.easing((time - start) / duration)
      if (fraction === last) return
      last = fraction
      paint(fraction)
    })
  }

  draw(time: number) {
    for (const frame of this.frames) frame(time)
  }

  clear() {
    for (const restore of this.cleanup.reverse()) restore()
    this.cleanup.length = this.frames.length = 0
    this.duration = 0
  }

  clip(mark: Mark, mask: Mask) {
    // Preserve viewport/overflow clips, including those owned by a parent group.
    if (mark.getClipPath()) return false
    this.cleanup.push(() => {
      if (mark.getClipPath() === mask) mark.removeClipPath()
    })
    mark.setClipPath(mask)
    return true
  }

  reveal(mark: Mark, bounds: Box, start: number, duration: number, xAt: (t: number) => number) {
    const rect = new echarts.graphic.Rect({ shape: { ...bounds, width: 0 } })
    if (!this.clip(mark, rect)) return
    this.tween(start, duration, t => rect.setShape({ width: t === 0 ? 0 : t === 1 ? bounds.width : Math.max(0, xAt(t) - bounds.x) }))
  }

  fade(mark: Mark | null | undefined, start: number, duration: number) {
    if (!mark || mark.ignore) return
    if (mark.isGroup) {
      for (const child of (mark as Group).children()) this.fade(child, start, duration)
      return
    }
    const shape = mark as InstanceType<typeof echarts.graphic.Rect>
    if (!shape.style || !shape.setStyle) return
    const opacity = shape.style.opacity
    if (opacity === 0) return
    this.cleanup.push(() => shape.setStyle({ opacity }))
    this.tween(start, duration, t => shape.setStyle({ opacity: (opacity ?? 1) * t }))
  }

  labels(mark: Mark, start: number) {
    this.fade(mark.getTextContent(), start, 90)
    this.fade(mark.getTextGuideLine(), start, 90)
  }

  stroke(mark: Mark, start: number, duration: number) {
    const line = mark as InstanceType<typeof echarts.graphic.Polyline>
    const original = line.style.strokePercent
    this.cleanup.push(() => {
      line.setStyle({ strokePercent: original })
      line.dirtyShape()
    })
    this.tween(start, duration, strokePercent => line.setStyle({ strokePercent }))
    this.labels(mark, start + duration - 60)
  }

  appear(mark: Mark, start: number) {
    if (mark.ignore) return
    this.cleanup.push(() => mark.show())
    this.tween(start, 1, t => { if (t) mark.show(); else mark.hide() })
  }
}
