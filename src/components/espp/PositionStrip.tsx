import { GhostTile, SkeletonTileRow } from '../PageSkeleton'
import StatTile from '../StatTile'
import type { EsppHeldTotals, EsppLotsResponse, EsppModelerOut } from '../../types/api'
import { formatCurrency, formatCurrencyWhole, formatPct, formatShares } from '../../utils/format'
import { PURCHASE_COST_HINT, limitRoom } from '../../utils/espp'
import '../panels.css'
import './espp.css'

// The one sentence a screen reader gets while the whole row is still a ghost.
export const STRIP_LABEL = 'Loading the ESPP headline…'

/** Why a quote-dependent tile has no figure — the delta line under its em dash. */
function unpricedNote(lots: EsppLotsResponse): string {
  return lots.espp_ticker === null ? 'no ESPP ticker configured' : 'no live quote'
}

/** The $25k tile's second line: the room left, in whole dollars. A recorded purchase over the
 *  limit counts in full, so the server's room can be NEGATIVE — then nothing is left, the overage is
 *  named, and the line takes the warning tone. Never "-$41,880 left". */
function roomLine(remaining: string): { delta: string; tone: 'neutral' | 'warn' } {
  const room = limitRoom(remaining)
  if (room.over === null) return { delta: `${formatCurrencyWhole(room.left)} left`, tone: 'neutral' }
  return {
    delta: `${formatCurrencyWhole(room.left)} left · over the limit by ${formatCurrencyWhole(room.over)}`,
    tone: 'warn',
  }
}

function gainTone(gain: string | null): 'positive' | 'negative' | 'neutral' {
  if (gain === null) return 'neutral'
  const n = Number(gain)
  return n > 0 ? 'positive' : n < 0 ? 'negative' : 'neutral'
}

/**
 * The page-top headline (2026-09-07 spec §4): four tiles from the lots feed, the $25k tile
 * from the modeler. Two feeds, ONE row — while neither has answered the row is a five-tile
 * ghost, and once one has, its tiles paint while the other feed's slots stay ghosts, so the
 * row's box never moves (the 2026-09-05 CLS lesson: a strip that appears out of nothing
 * shoved every card below it). Every figure is the server's `totals` / modeler total.
 */
export default function PositionStrip({
  lots,
  lotsBusy,
  modeler,
  modelerBusy,
  modelerDirty,
  assumptionsDirty = false,
}: {
  lots: EsppLotsResponse | null
  lotsBusy: boolean
  modeler: EsppModelerOut | null
  modelerBusy: boolean
  /** The modeler card's dirty flag: the $25k figure is stale until the rows are saved. */
  modelerDirty: boolean
  assumptionsDirty?: boolean
}) {
  // A warm snapshot written before this batch has no `totals`: not loaded yet, not empty.
  const held: EsppHeldTotals | undefined = lots?.totals?.held
  if (held === undefined && modeler === null) {
    // Both feeds failed with nothing cached: the page banner carries that; a ghost that never
    // resolves would only promise something that is not coming.
    if (!lotsBusy && !modelerBusy) return null
    return <SkeletonTileRow tiles={5} row="five" className="metric-strip" label={STRIP_LABEL} />
  }
  // …and the same rule per feed once the OTHER one has painted: a failed feed with nothing
  // cached shows its slots as em dashes (the banner names why), and only a feed still in
  // flight — a pre-batch snapshot included, since its mount fetch is that flight — ghosts.
  const lotsFailed = held === undefined && !lotsBusy
  const modelerFailed = modeler === null && !modelerBusy
  // Dim only what is being revalidated OVER something already painted.
  const dim = (held !== undefined && lotsBusy) || (modeler !== null && modelerBusy)
  const room = modeler === null ? null : roomLine(modeler.totals.remaining_25k)
  return (
    <div className={`loading-dim${dim ? ' is-loading' : ''}`}>
      {/* Five tiles on ONE row at 1440 (2026-09-13 polish spec §12): the modifier pins five
          equal tracks above the 1000px container width, and .stat-value's cqi cap shrinks the
          figures to fit. Below 1000px it is 3 + 2 (panels.css), never 4 + 1. */}
      <div className="kpi-row kpi-row-5 metric-strip">
        {held === undefined || lots === null ? (
          lotsFailed ? (
            <>
              <StatTile label="Market value" value="—" hint="Your unsold lots at the current quote." />
              <StatTile label="Purchase cost" value="—" hint={PURCHASE_COST_HINT} />
              <StatTile label="Unrealized gain" value="—" hint="Market value less purchase cost; the percentage is against cost. Realized gains from sold lots are in the lots table's totals row." />
              <StatTile label="Shares held" value="—" hint="Unsold ESPP shares across every lot." />
            </>
          ) : (
            <>
              <GhostTile />
              <GhostTile />
              <GhostTile />
              <GhostTile />
            </>
          )
        ) : (
          <>
            <StatTile
              label="Market value"
              value={formatCurrency(held.market_value)}
              // The quote the strip is priced at (2026-09-25 polish spec §4.4); unpriced, why not.
              delta={held.market_value === null || lots.current_price === null ? unpricedNote(lots) : `${lots.espp_ticker ?? 'Quote'} ${formatCurrency(lots.current_price)}`}
              tone="neutral"
              hint="Your unsold lots at the current quote."
            />
            <StatTile
              label="Purchase cost"
              value={formatCurrency(held.cost_basis)}
              // What a held share cost, the server's own average (spec §4.4).
              delta={held.avg_paid === null ? undefined : `avg ${formatCurrency(held.avg_paid)} / sh`}
              tone="neutral"
              hint={PURCHASE_COST_HINT}
            />
            <StatTile
              label="Unrealized gain"
              value={formatCurrency(held.gain_amount)}
              delta={held.gain_pct === null ? unpricedNote(lots) : formatPct(held.gain_pct)}
              tone={gainTone(held.gain_amount)}
              hint="Market value less purchase cost; the percentage is against cost. Realized gains from sold lots are in the lots table's totals row."
            />
            <StatTile
              label="Shares held"
              value={formatShares(held.shares)}
              delta={`${held.lots} ${held.lots === 1 ? 'lot' : 'lots'}`}
              tone="neutral"
              hint="Unsold ESPP shares across every lot."
            />
          </>
        )}
        {modeler === null ? (
          modelerFailed ? (
            // No payload, so no year to name it by.
            <StatTile
              label="$25k limit used"
              value="—"
              hint="The Purchase modeler's chained total against the IRS §423 ceiling, at its current year and knobs — the meter in that card draws the same figure long."
            />
          ) : (
            <GhostTile />
          )
        ) : (
          <StatTile
            label={`$25k limit used — ${modeler.year}`}
            value={formatCurrency(modeler.totals.total_25k_value)}
            delta={room?.delta}
            tone={room?.tone ?? 'neutral'}
            hint="The Purchase modeler's chained total against the IRS §423 ceiling, at its current year and knobs — the meter in that card draws the same figure long."
          />
        )}
      </div>
      {/* The card's own dirty note, echoed beside the headline it disclaims — the tile and the
          meter must never disagree silently (2026-08-31 review round). */}
      {(modelerDirty || assumptionsDirty) && modeler !== null && (
        <p className="drill-hint">
          {modelerDirty
            ? 'Unsaved period edits below — this figure is stale until you save & recalculate.'
            : 'Annual assumptions changed. Recalculate the preview to update the limit used.'}
        </p>
      )}
    </div>
  )
}
