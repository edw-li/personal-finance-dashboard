import { contour, offset } from './distance'
import type { Mark, Scene, Series } from './scene'

interface Ribbon {
  x1: number; y1: number; x2: number; y2: number
  cpx1: number; cpy1: number; cpx2: number; cpy2: number
  extent: number
  orient: string
}

interface Link {
  source: string
  target: string
  mark: Mark
  shape: Ribbon
}

// ECharts' horizontal ribbons have two parallel cubic edges. Measuring one
// also measures the centerline, with the exact same x at every point.
function ribbonPace(s: Ribbon) {
  const points = []
  for (let i = 0; i <= 48; i++) {
    const t = i / 48, u = 1 - t
    const a = u ** 3, b = 3 * u * u * t, c = 3 * u * t * t, d = t ** 3
    points.push(
      a * s.x1 + b * s.cpx1 + c * s.cpx2 + d * s.x2,
      a * s.y1 + b * s.cpy1 + c * s.cpy2 + d * s.y2,
    )
  }
  return contour([points], s.x1, s.x2)
}

export function drawFlow(scene: Scene, { model }: Series) {
  const nodes = model.getData()
  const edges = model.getData('edge')
  if (edges.count() > 120) return
  const columns = new Map<number, Link[]>()
  const sources = new Set<string>()
  edges.eachItemGraphicEl((mark, i) => {
    const s = (mark as Mark & { shape?: Ribbon }).shape
    const { source, target, value } = edges.getRawDataItem(i) as { source: string; target: string; value: number }
    if (!s || s.orient !== 'horizontal' || !(s.x2 > s.x1) || !(s.extent > 0) || !(value > 0)) return
    const links = columns.get(s.x1) ?? []
    links.push({ source, target, mark, shape: s })
    columns.set(s.x1, links)
    sources.add(source)
  })
  if (columns.size === 0 || columns.size > 4) return

  // Continue the main paycheck chain first, then fan out the deductions.
  // Spending can have multiple sources feeding the very same destination.
  const arrivals = new Map<string, number>()
  const span = Math.min(340, 555 / columns.size)
  for (const x of [...columns.keys()].sort((a, b) => a - b)) {
    const links = columns.get(x)!
    links.sort((a, b) => Number(sources.has(b.target)) - Number(sources.has(a.target)))
    const ready = Math.max(...links.map(link => arrivals.get(link.source) ?? 0))
    links.forEach(({ mark, shape: s, source, target }, rank) => {
      const pace = ribbonPace(s)
      if (!pace) return
      const delay = columns.size === 1 ? offset(rank, links.length, 170, 32) : offset(rank, links.length, 65, 33)
      // Refunds and drawdown can join at the last column without an
      // incoming edge. Introduce them when that stage actually starts.
      if (ready && !arrivals.has(source)) arrivals.set(source, ready)
      const start = ready + delay
      // Several salary streams can merge into gross. They arrive together
      // so downstream stages never accumulate extra waits per earner.
      const end = (sources.has(target) ? ready : start) + span
      arrivals.set(target, Math.max(end, arrivals.get(target) ?? 0))
      const top = Math.min(s.y1, s.y2, s.cpy1, s.cpy2)
      const bottom = Math.max(s.y1, s.y2, s.cpy1, s.cpy2) + s.extent
      scene.reveal(mark, { x: s.x1, y: top - 2, width: s.x2 - s.x1, height: bottom - top + 4 }, start, end - start, pace)
    })
  }
  nodes.eachItemGraphicEl((mark, index) => {
    const { name } = nodes.getRawDataItem(index) as { name: string }
    const end = arrivals.get(name)
    if (!end) return
    scene.fade(mark, end - 45, 75)
    scene.labels(mark, end - 45)
  })
}
