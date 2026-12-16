/** Coordinates here have already been projected through the visible axes (including
 * log scales, zoom and aspect ratio). Never measure dates or balances in data units. */
export type Points = ArrayLike<number>
export type Pace = (fraction: number) => number

/** Cubic ease-in-out, applied to distance along the rendered path. */
export function ease(t: number) {
  if (t <= 0) return 0
  if (t >= 1) return 1
  return t < 0.5 ? 4 * t ** 3 : 1 - 4 * (1 - t) ** 3
}

/** Bring velocity and acceleration to zero at both ends of each Sankey stage. */
export function smootherstep(t: number) {
  if (t <= 0) return 0
  if (t >= 1) return 1
  return t * t * t * (10 + t * (6 * t - 15))
}

/** Overlapping layers can add up to an almost constant speed. Ease the
 * common boundary, retaining enough linear time for a smooth handoff. */
export function stackTime(elapsed: number, duration: number) {
  if (elapsed <= 0) return 0
  if (elapsed >= duration) return duration
  return 0.52 * elapsed + 0.48 * duration * ease(elapsed / duration)
}

/** Sine ease-in-out softens the handoff between stack layers. */
export function layerProgress(t: number) {
  return t <= 0 ? 0 : t >= 1 ? 1 : (1 - Math.cos(t * Math.PI)) / 2
}

/** Keep the last start inside the same budget, even on a long ledger. */
export function offset(index: number, count: number, spread: number, step: number) {
  return count <= 1 ? 0 : index * Math.min(step, spread / (count - 1))
}

/** A piecewise-linear distance → x lookup. An interval with several traces
 * costs their mean screen length, so comparisons never lead each other in time.
 * A real gap advances through the empty space without inventing a connecting stroke. */
export function contour(traces: Points[], left: number, right: number): Pace | null {
  if (!(right > left) || !Number.isFinite(right - left)) return null
  const events = new Map<number, { slope: number; count: number }>()
  const change = (x: number, slope: number, count: number) => {
    const event = events.get(x)
    if (event) { event.slope += slope; event.count += count }
    else events.set(x, { slope, count })
  }
  for (const p of traces) {
    for (let i = 2; i < p.length; i += 2) {
      const x = p[i - 2], next = p[i]
      const dx = next - x, dy = p[i + 1] - p[i - 1]
      if (!Number.isFinite(dx) || !Number.isFinite(dy) || next <= left || x >= right) continue
      // Steps and folded paths need another kind of reveal.
      if (dx <= 0) return null
      const slope = Math.hypot(dx, dy) / dx
      change(Math.max(left, x), slope, 1)
      change(Math.min(right, next), -slope, -1)
    }
  }
  if (!events.size) return null
  change(left, 0, 0)
  change(right, 0, 0)
  const xs = [...events.keys()].sort((a, b) => a - b)
  const lengths = [0]
  let slopes = 0, count = 0, length = 0
  for (let i = 0; i < xs.length - 1; i++) {
    const event = events.get(xs[i])!
    slopes += event.slope
    count += event.count
    length += (xs[i + 1] - xs[i]) * (count ? slopes / count : 1)
    lengths.push(length)
  }
  if (!(length > 0) || !Number.isFinite(length)) return null
  return fraction => {
    if (fraction <= 0) return left
    if (fraction >= 1) return right
    const target = fraction * length
    let lo = 0, hi = xs.length - 1
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1
      if (lengths[mid] <= target) lo = mid
      else hi = mid
    }
    return xs[lo] + (xs[hi] - xs[lo]) * (target - lengths[lo]) / (lengths[hi] - lengths[lo])
  }
}
