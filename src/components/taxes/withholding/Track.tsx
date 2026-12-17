import type { CSSProperties } from 'react'
import { Check } from 'lucide-react'
import InfoHint from '../../InfoHint'
import type { WithholdingSafeHarbor } from '../../../types/api'
import { formatCurrency } from '../../../utils/format'
import { balanceFace, trackGeometry } from '../withholdingTrack'

const at = (pct: number) => ({ '--at': `${pct}%` }) as CSSProperties

/**
 * The year as one bar (2026-12-16 secondary tabs spec §1.2): solid accent = withheld so far, dim
 * accent = the rest of the projection, an outlined red segment = what filing settles, green = the
 * withholding past the liability on a refund. A tick marks the safe harbor. The bar and its ticks
 * are pictures (aria-hidden); the legend carries every figure, and each is the server's string.
 * Nothing is drawn when the engine refused the year.
 */
export default function Track({
  label,
  liability,
  ytd,
  projected,
  balance,
  harbor,
  harborLead,
  taxLabel,
  taxHint,
  projectedHint,
}: {
  /** The figure's accessible name. */
  label: string
  liability: string | null
  ytd: string
  projected: string
  balance: string | null
  harbor: WithholdingSafeHarbor | null
  /** "Safe harbor (approx.)" on the combined track; "Safe harbor" per jurisdiction, the statutory rule. */
  harborLead: string
  /** The legend's total: "Projected tax", "Federal tax", "California tax". */
  taxLabel: string
  taxHint?: string
  projectedHint?: string
}) {
  const geometry = trackGeometry({ liability, ytd, projected, harbor: harbor?.effective_threshold ?? null })
  if (geometry === null) return null
  // The display-only sign/abs on the server's own balance, as the verdict reads it.
  const face = balanceFace(balance)
  const amount = face.amount === null ? null : formatCurrency(Math.abs(face.amount))
  return (
    <figure className="wio-track" aria-label={label} data-harbor={harbor === null ? undefined : ''}>
      <div className="wio-barbox">
        {harbor !== null && geometry.harbor !== null && (
          <>
            <span className={`wio-tick-label is-${geometry.harbor.side}`} style={at(geometry.harbor.pct)}>
              {`${harborLead} ${formatCurrency(harbor.effective_threshold)} · `}
              {harbor.met ? (
                <b className="is-met">
                  <Check aria-hidden="true" />
                  covered
                </b>
              ) : (
                <b className="is-unmet">not covered</b>
              )}
            </span>
            <span className="wio-tick" aria-hidden="true" style={at(geometry.harbor.pct)} />
          </>
        )}
        {geometry.liabilityTick !== null && (
          <span className="wio-tick is-liability" aria-hidden="true" style={at(geometry.liabilityTick)} />
        )}
        <div className="tax-breakdown-bar wio-bar" aria-hidden="true">
          {geometry.segments.map((segment) => (
            <span key={segment.kind} className={`wio-seg is-${segment.kind}`} style={{ flexGrow: segment.grow }} />
          ))}
        </div>
      </div>
      <figcaption className="wio-legend">
        <span className="wio-key is-sofar">Withheld so far · {formatCurrency(ytd)}</span>
        <span className="wio-key is-tocome">
          Projected for the year · {formatCurrency(projected)}
          {projectedHint !== undefined && <InfoHint text={projectedHint} />}
        </span>
        {face.amount !== null && face.amount > 0 && <span className="wio-key is-gap">To pay at filing · {amount}</span>}
        {face.amount !== null && face.amount < 0 && <span className="wio-key is-over">Refund expected · {amount}</span>}
        <span className="wio-legend-total">
          {taxLabel} <b>{formatCurrency(liability)}</b>
          {taxHint !== undefined && <InfoHint text={taxHint} />}
        </span>
      </figcaption>
    </figure>
  )
}
