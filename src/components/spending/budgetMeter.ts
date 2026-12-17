// The Budget card's bullet meters (2026-12-16 secondary tabs §6.1), pure. Display-only geometry on
// the figures the card already prints: it places marks and prints nothing.

export interface MeterFigures {
  spent: number
  budget: number
}

/** Where a row's marks stand, as percentages of the track. `cut` is the limit's place inside the
 *  fill itself (the share of the bar that was within the limit), and null unless spent is past it. */
export interface MeterGeometry {
  fill: number
  tick: number
  cut: number | null
}

const size = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0)
const share = (part: number, whole: number) => Math.min(100, (size(part) / whole) * 100)

/** One dollar scale for the listed rows: the largest spend or budget among them, 0 when none has one. */
export function meterScale(rows: readonly MeterFigures[]): number {
  return rows.reduce((top, { spent, budget }) => Math.max(top, size(spent), size(budget)), 0)
}

export function meterGeometry(spent: number, budget: number, scale: number): MeterGeometry {
  const whole = size(scale)
  if (whole === 0) return { fill: 0, tick: 0, cut: null }
  const over = size(spent) > 0 && spent > budget
  return {
    fill: share(spent, whole),
    tick: share(budget, whole),
    cut: over ? share(budget, spent) : null,
  }
}
