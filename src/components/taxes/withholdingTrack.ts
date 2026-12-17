import type { ReconciliationRow } from '../../types/api'
import type { Tone } from '../../utils/tone'
import { projectedDetail } from './reconciliation'

// "Will I owe?"'s display helpers (2026-12-16 secondary tabs spec §1). Pure, and display-only in
// the utils/format.ts Number() sense: the sign of a server balance picks words, and ratios of
// server figures place bars and ticks. Nothing here returns a figure the card prints.

/**
 * The words, tone and glyph a balance wears — read once for the combined balance and once per
 * jurisdiction, so the answer and the legs cannot disagree about what "positive" means.
 *
 * NULL is its own state: the server sends null for the liability AND the balance when it
 * REFUSED to price the year, and Number(null) is 0 — which would render as a confident
 * "dead even" beside a $0.00 balance.
 */
export function balanceFace(raw: string | null): {
  amount: number | null
  tone: Tone
  direction: 'up' | 'down' | undefined
  words: string
} {
  const amount = raw === null ? null : Number(raw)
  return {
    amount,
    // Owing is the BAD direction, so the tone is the inverse of the number's sign — while the
    // glyph follows the NUMBER (a balance that grew points up however unwelcome it is).
    tone: amount === null || amount === 0 ? 'neutral' : amount > 0 ? 'negative' : 'positive',
    direction: amount === null || amount === 0 ? undefined : amount > 0 ? 'up' : 'down',
    words:
      amount === null
        ? 'no liability to compare'
        : amount > 0
          ? 'to pay at filing'
          : amount < 0
            ? 'refund expected'
            : 'dead even',
  }
}

/** solid accent = withheld so far; dim accent = the rest of the projection; outlined red = what
 *  filing settles; green = withholding past the liability (solid withheld, dim to come). */
export type SegmentKind = 'sofar' | 'tocome' | 'gap' | 'over-sofar' | 'over-tocome'

export interface TrackGeometry {
  /** max(liability, projected withholding): the bar's full length. */
  scale: number
  /** In order, left to right, as flex-grow weights; empty segments are left out. */
  segments: { kind: SegmentKind; grow: number }[]
  /** A refund's liability, as a percentage of the track; null otherwise (an owing bar ends at it). */
  liabilityTick: number | null
  /** The safe-harbor tick as a percentage of the track, and the side its label sits on. */
  harbor: { pct: number; side: 'left' | 'right' } | null
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

/**
 * One bar for the year (spec §1.2): projected tax against projected withholding on the scale
 * max(liability, projected). Inputs are the server's decimal strings. Null when the engine refused
 * the year (no liability) or there is nothing to scale.
 */
export function trackGeometry({ liability, ytd, projected, harbor }: {
  liability: string | null
  ytd: string
  projected: string
  harbor: string | null
}): TrackGeometry | null {
  if (liability === null) return null
  const tax = Math.max(0, Number(liability))
  const withheld = Math.max(0, Number(projected))
  const scale = Math.max(tax, withheld)
  if (!(scale > 0)) return null
  // Withheld so far is part of the projection; it never draws past it.
  const sofar = clamp(Number(ytd), 0, withheld)
  const raw: { kind: SegmentKind; grow: number }[] =
    withheld > tax
      ? sofar <= tax
        ? [
            { kind: 'sofar', grow: sofar },
            { kind: 'tocome', grow: tax - sofar },
            { kind: 'over-tocome', grow: withheld - tax },
          ]
        : [
            { kind: 'sofar', grow: tax },
            { kind: 'over-sofar', grow: sofar - tax },
            { kind: 'over-tocome', grow: withheld - sofar },
          ]
      : [
          { kind: 'sofar', grow: sofar },
          { kind: 'tocome', grow: withheld - sofar },
          { kind: 'gap', grow: tax - withheld },
        ]
  const pct = (value: number) => clamp((value / scale) * 100, 0, 100)
  const harborPct = harbor === null ? null : pct(Number(harbor))
  return {
    scale,
    segments: raw.filter((segment) => segment.grow > 0),
    liabilityTick: withheld > tax ? pct(tax) : null,
    // Under 40% of the track the label would run off its left edge: it sits right of the tick.
    harbor: harborPct === null ? null : { pct: harborPct, side: harborPct < 40 ? 'right' : 'left' },
  }
}

/** The reconciliation table's one scale: its largest absolute tax effect (spec §1.6). */
export function effectScale(rows: Pick<ReconciliationRow, 'tax_effect'>[]): number {
  return rows.reduce((max, row) => Math.max(max, Math.abs(Number(row.tax_effect))), 0)
}

/**
 * A line's diverging tax-effect bar (spec §1.6): down (left of the axis, green) when matching it
 * lowers tax, up (right, red) when it raises it; `pct` is the share of its half. Null under half a
 * dollar, where the figure reads "no change".
 */
export function effectBar(value: string, max: number): { side: 'down' | 'up'; pct: number } | null {
  const amount = Number(value)
  if (Math.abs(amount) < 0.5 || !(max > 0)) return null
  return { side: amount < 0 ? 'down' : 'up', pct: clamp((Math.abs(amount) / max) * 100, 0, 100) }
}

/**
 * The projection detail every paycheck-sourced row of one person shares ("12 checks from Jul 15"),
 * printed once in the person's header instead of on each row (spec §1.6). Null when the person has
 * no paycheck row, or the rows disagree (a capped 401(k)), or the detail is missing.
 */
export function sharedPaycheckDetail(rows: ReconciliationRow[], year: number): string | null {
  const details = rows.filter((row) => row.source === 'paycheck').map((row) => projectedDetail(row, year))
  if (details.length === 0 || details[0] === null) return null
  return details.every((detail) => detail === details[0]) ? details[0] : null
}
