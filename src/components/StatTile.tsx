import { Fragment, useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import InfoHint from './InfoHint'
import ProportionTrack from './ProportionTrack'
import RollingFigure from './RollingFigure'
import TileTrend from './TileTrend'
import type { TileTrendData } from './TileTrend'
import { parseFigure } from './figure'
import { MetricInfoButton } from './details/MetricInspector'
import type { MetricEvidence } from '../types/metrics'
import { prefersReducedMotion } from './useReducedMotion'
import { figureArriving, TRAVEL_ATTRIBUTE } from './shell/figureTravel'
import type { TravelId } from './shell/figureTravel'
import { MOTION_MS, EASE_OUT, easeInOut } from '../theme/motion'
import './panels.css'

interface CountUp {
  value: number
  format: (n: number) => string
}

// The settle runs only when every leg holds; the useState initializer and the effect share
// this single predicate so the zero-frame can never strand. The reduced-motion read is the
// shared one (useReducedMotion.ts) — a synchronous call, because it runs in an initializer.
function shouldCountUp(countUp: CountUp | undefined): countUp is CountUp {
  return (
    countUp !== undefined &&
    typeof requestAnimationFrame === 'function' &&
    !prefersReducedMotion()
  )
}

// As long as the chart beside it takes to draw, and at the same pace (theme/motion.ts): the
// figure and the line land together.
const COUNT_UP_MS = MOTION_MS.arrive

// Stat-tile contract (dataviz): label · value · optional delta. A delta speaks on three
// redundant channels, never on colour alone (CVD-safe): the GLYPH carries which way the
// number moved, the COLOUR (`tone`) carries whether that move is good, and the caller's
// own wording carries the judgment in words. "Direction × whether up is good" is still the
// caller's job — pass `tone`.
//
// Direction defaults to the tone, which is right whenever up is good. But a delta measured
// against a REFERENCE can have the two disagree — spending above its 12-month average went
// UP and that is BAD — and a tone-derived glyph would then point the wrong way and lie
// about the number. Pass `direction` explicitly in that case; it overrides the default and
// leaves colour and wording to carry the judgment.
export default function StatTile({
  label,
  value,
  unit,
  delta,
  tone,
  direction,
  hint,
  hero = false,
  countUp,
  evidence,
  badge,
  preview,
  progress,
  trend,
  travel,
}: {
  label: string
  value: string
  /** Words that complete the value, set small on a line of their own ("of paths through 2075")
   *  so a reading longer than a figure still fits the tile (2026-09-23 correctness spec §R7). */
  unit?: string
  delta?: string
  /** `warn` is a caution (amber) with no glyph of its own — the Projection's borderline verdict. */
  tone?: 'positive' | 'negative' | 'neutral' | 'warn'
  /** `none`: the delta is a verdict, not a movement — no glyph whatever the tone (the caller's
   *  words and a badge carry the judgment; 2026-09-23 correctness spec §R7). */
  direction?: 'up' | 'down' | 'none'
  hint?: string
  hero?: boolean
  evidence?: MetricEvidence
  /** A small status pill at the top right, beside the label ("Not yet reviewed"). */
  badge?: ReactNode
  preview?: React.HTMLAttributes<HTMLDivElement> & { 'data-related'?: boolean }
  progress?: number
  /** Settle the value from 0 on a FRESH first paint (2026-08-27 spec §8), over a chart's entrance.
   *  Callers gate it themselves (never on cached paints); the final frame renders
   *  `value` exactly. Additive — omitted means today's static render. */
  countUp?: CountUp
  /** The figure's last twelve months, drawn small in the room right of it (TileTrend). It takes
   *  none of the tile's layout, so the tile with one is the tile without one wherever it cannot
   *  fit. A tile with a `unit` line never draws one: the unit sits where the trend would. */
  trend?: TileTrendData
  /** The headline figure that travels between Overview and this page (shell/figureTravel): the
   *  figure carries the id while it stands still, and a tile mounting as that very figure arrives
   *  does not count up, because the reader has been looking at the number the whole way. */
  travel?: TravelId
}) {
  // Mount-captured on purpose: the settle is a first-paint flourish, and a later prop
  // (a revalidation's new number) must update the tile directly, not restart the count.
  // `settle` is re-evaluated every render but only ever READ on the first one — both
  // initializers below take it, so the zero-frame and the effect still share one predicate
  // while nothing reads `countUpRef.current` during render (react-hooks/refs).
  const settle = shouldCountUp(countUp) && !figureArriving(travel, value) ? countUp : undefined
  const countUpRef = useRef(settle)
  const figure = useRef<HTMLSpanElement>(null)
  const previousValue = useRef(value)
  useEffect(() => {
    const before = previousValue.current
    previousValue.current = value
    if (value === before || before === '—' || value === '—' || prefersReducedMotion()) return
    // Two figures: the digits travel to the new value, and that is the cue (RollingFigure).
    // The wash stays for a value that is words, a date for one, which has nothing to roll.
    if (parseFigure(before) !== null && parseFigure(value) !== null) return
    const cue = figure.current?.animate?.(
      [{ backgroundColor: 'var(--accent-wash)' }, { backgroundColor: 'transparent' }],
      { duration: MOTION_MS.flash, easing: EASE_OUT },
    )
    return () => cue?.cancel?.()
  }, [value])
  const [display, setDisplay] = useState<string | null>(() =>
    settle !== undefined ? settle.format(0) : null,
  )
  // A count-up writes the figure every frame, so its digits are set, never rolled. They stay
  // set for one frame past the last, or the step from the final eased frame to the caller's
  // exact string would roll on its own, a beat after the count had visibly ended.
  const [counting, setCounting] = useState(settle !== undefined)
  useEffect(() => {
    const target = countUpRef.current
    if (target === undefined) return
    const start = performance.now()
    let frame = 0
    const tick = (now: number) => {
      // Clamped at BOTH ends. A browser's rAF stamp shares `performance.now()`'s origin, so
      // the low end is theory there — but jsdom's do NOT (its window's origin trails the
      // process clock by seconds), and an unclamped negative t runs the ease backwards into
      // a nine-figure negative dollar amount rather than merely starting late.
      const t = Math.min(1, Math.max(0, (now - start) / COUNT_UP_MS))
      if (t >= 1) {
        // Final frame: clear the override — the caller's exact string takes over.
        setDisplay(null)
        frame = requestAnimationFrame(() => setCounting(false))
        return
      }
      setDisplay(target.format(target.value * easeInOut(t)))
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [])
  const glyph =
    direction === 'none'
      ? ''
      : direction === 'up'
        ? '▲'
        : direction === 'down'
          ? '▼'
          : tone === 'positive'
            ? '▲'
            : tone === 'negative'
              ? '▼'
              : ''
  // One native control, with the amount as a second click target. Keep the
  // existing keyboard stop, focus return and receipt details together.
  const triggerId = useId()
  const Value = evidence ? 'label' : 'div'
  const clauses = delta === undefined ? [] : clausesOf(delta)
  const shown = display ?? value
  const rolling = parseFigure(shown)
  const glyphSpan = glyph ? <span className="stat-delta-glyph" aria-hidden="true">{glyph} </span> : null
  return (
    <div className={hero ? 'stat-tile stat-tile-hero' : 'stat-tile'} {...preview}>
      {/* Shared header, value and delta tracks keep the figures aligned without reserving
          an empty badge line. A badge stays at the header's top right. */}
      <div className="stat-header">
        <div className="stat-label">
          <span className="stat-label-text">
            {label}
            {(hint !== undefined || evidence !== undefined) && (
              <span className="stat-label-info">
                {'\u00a0'}
                {hint !== undefined && evidence === undefined && <InfoHint text={hint} />}
                {evidence !== undefined && <MetricInfoButton evidence={evidence} triggerId={triggerId} />}
              </span>
            )}
          </span>
        </div>
        {badge !== undefined && <span className="stat-badge" data-status={evidence?.completeness}>{badge}</span>}
      </div>
      <Value className="stat-value" htmlFor={evidence ? triggerId : undefined}>
        {/* The figure is what .stat-value's container width sizes (panels.css). */}
        {/* The figure box is what travels (shell/figureTravel): the ink and the transparent string
            move as one picture, and the digit slots inside it are generated content it carries.
            Marked only while it stands still, so a count-up in progress is never captured. */}
        <span ref={figure} className="stat-value-figure" {...(travel !== undefined && !counting ? { [TRAVEL_ATTRIBUTE]: travel } : {})}>
          {rolling === null ? shown : <RollingFigure figure={rolling} text={shown} still={counting} />}
        </span>
        {unit !== undefined && <span className="stat-value-unit"> {unit}</span>}
        {trend !== undefined && unit === undefined && <TileTrend trend={trend} figure={value} />}
      </Value>
      {/* Always present, empty without a delta: the line is the row's, not this tile's. */}
      <div className={`stat-delta stat-delta-${tone ?? 'neutral'}`}>
        {clauses.length === 1 && (
          <>
            {glyphSpan}
            {delta}
          </>
        )}
        {clauses.length > 1 &&
          clauses.map((clause, i) => (
            <Fragment key={i}>
              {i > 0 && ' '}
              {/* One unbreakable clause (spec §4.3): the line breaks between "…since Sep 1" and
                  "· 21 days", never inside "Sep 1" or "21 days". */}
              <span className="stat-delta-clause">
                {i === 0 ? glyphSpan : '· '}
                {clause}
              </span>
            </Fragment>
          ))}
        {progress !== undefined && <ProportionTrack ratio={progress} />}
      </div>
    </div>
  )
}

/** A delta's clauses: its top-level " · " splits it ("…since Sep 1" | "21 days"); one inside
 *  parentheses never does ("(Sep 1 → Sep 22 · provisional)" stays whole). */
function clausesOf(delta: string): string[] {
  const clauses: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < delta.length; i++) {
    const char = delta[i]
    if (char === '(') depth++
    else if (char === ')') depth = Math.max(0, depth - 1)
    else if (depth === 0 && delta.startsWith(' · ', i)) {
      clauses.push(delta.slice(start, i))
      start = i + 3
      i += 2
    }
  }
  clauses.push(delta.slice(start))
  return clauses
}
