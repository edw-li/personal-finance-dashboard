import type { CSSProperties } from 'react'
import { figureWidthCh } from './figure'
import './tileTrend.css'

/** A headline tile's last twelve months, drawn small beside its figure. The shape says what kind
 *  of number the figure is: a LINE for a balance, BARS for money per month, a SPLIT (one segmented
 *  bar) for a whole made of parts. Values are the signed series the tile's own figure and delta
 *  come from, so a trend can never disagree with the arrow under the figure: a liability is
 *  negative, and more debt draws lower. A value that is not a finite number is a gap, not a zero. */
export type TileTrendData =
  | { kind: 'line'; values: readonly number[] }
  | { kind: 'bars'; values: readonly number[] }
  | { kind: 'split'; parts: readonly { label: string; value: number }[] }

/** Fewer points than this is not a trend: two points are the delta again, drawn. */
const MIN_POINTS = 3

// The plot's own units. The SVG stretches to its box (preserveAspectRatio="none"), so these are
// proportions; strokes keep their width through `vector-effect` (tileTrend.css).
const W = 100
const H = 100
const PAD = 8

/** Pure SVG on purpose, as the portfolio table's Sparkline is: an ECharts instance per tile would
 *  cost more than everything else the tile draws. Neutral ink on purpose too: the delta under the
 *  figure says whether the move is good, and a second, coloured verdict beside it could only
 *  repeat it or contradict it. The trend repeats what the page already says in numbers, so it is
 *  hidden from assistive tech. `figure` is the tile's value: the trend keeps clear of its width. */
export default function TileTrend({ trend, figure }: { trend: TileTrendData; figure: string }) {
  const body = trend.kind === 'split' ? splitBody(trend.parts) : plotBody(trend)
  if (body === null) return null
  return (
    <span className="stat-trend" aria-hidden="true" style={{ '--figure-ch': figureWidthCh(figure) } as CSSProperties}>
      {body}
    </span>
  )
}

function plotBody(trend: Extract<TileTrendData, { kind: 'line' | 'bars' }>) {
  const { values } = trend
  const finite = values.filter(Number.isFinite)
  if (finite.length < MIN_POINTS) return null
  // Bars stand on zero, so their scale always holds it; a balance's line uses its own range.
  const low = trend.kind === 'bars' ? Math.min(0, ...finite) : Math.min(...finite)
  const high = trend.kind === 'bars' ? Math.max(0, ...finite) : Math.max(...finite)
  // A flat line sits at mid-height: on the floor it would read "at its lowest".
  const y = (v: number) => (high === low ? H / 2 : PAD + ((high - v) / (high - low)) * (H - 2 * PAD))
  // The latest finite point (this lib target has no findLastIndex).
  let last = values.length - 1
  while (!Number.isFinite(values[last])) last--
  if (trend.kind === 'bars') {
    const slot = W / values.length
    const zero = y(0)
    return (
      <svg className="stat-trend-plot" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" focusable="false">
        {values.map((v, i) =>
          Number.isFinite(v) ? (
            <rect
              key={i}
              className={i === last ? 'stat-trend-bar is-now' : 'stat-trend-bar'}
              x={i * slot + slot * 0.18}
              width={slot * 0.64}
              y={Math.min(zero, y(v))}
              height={Math.max(Math.abs(zero - y(v)), 0.5)}
            />
          ) : null,
        )}
      </svg>
    )
  }
  const x = (i: number) => (i / (values.length - 1)) * W
  // One run of the line per stretch of finite points: a gap stays a gap.
  const runs: [number, number][][] = [[]]
  values.forEach((v, i) => {
    if (Number.isFinite(v)) runs[runs.length - 1].push([x(i), y(v)])
    else if (runs[runs.length - 1].length > 0) runs.push([])
  })
  const joined = (run: [number, number][]) => run.map(([px, py]) => `${px.toFixed(2)},${py.toFixed(2)}`).join('L')
  const drawn = runs.filter((run) => run.length > 0)
  const line = drawn.map((run) => `M${joined(run)}`).join('')
  const area = drawn.map((run) => `M${run[0][0].toFixed(2)},${H}L${joined(run)}L${run[run.length - 1][0].toFixed(2)},${H}Z`).join('')
  const now = `M${x(last).toFixed(2)},${y(values[last]).toFixed(2)}l0,0`
  return (
    <svg className="stat-trend-plot" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" focusable="false">
      <path className="stat-trend-area" d={area} />
      <path className="stat-trend-line" d={line} />
      {/* The latest point, the one the figure states: a round cap on a zero-length stroke stays a
          dot however far the plot is stretched, where a <circle> would become an ellipse. */}
      <path className="stat-trend-now" d={now} />
    </svg>
  )
}

function splitBody(parts: readonly { label: string; value: number }[]) {
  // A split is of a positive whole into non-negative parts; anything else has no honest bar.
  if (parts.some((part) => !Number.isFinite(part.value) || part.value < 0)) return null
  const shown = parts.filter((part) => part.value > 0)
  const total = shown.reduce((sum, part) => sum + part.value, 0)
  if (shown.length < 2 || total <= 0) return null
  return (
    // The caption is generated content (tileTrend.css), so the tile's text stays its figure's.
    <span className="stat-trend-split" data-caption={shown.map((part) => part.label).join(' · ')}>
      <span className="stat-trend-parts">
        {shown.map((part, i) => (
          <span key={part.label} className="stat-trend-part" data-part={i} style={{ flexGrow: part.value }} />
        ))}
      </span>
    </span>
  )
}
