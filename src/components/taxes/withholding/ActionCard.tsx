import { Fragment, useId } from 'react'
import { Link } from 'react-router-dom'
import type { WithholdingJurisdiction, WithholdingOut } from '../../../types/api'
import { formatCurrency } from '../../../utils/format'
import type { TaxNavigate } from '../taxSections'

/**
 * The card's one call to action (2026-12-16 secondary tabs spec §1.5), its blocks top to bottom:
 * price the year (no bracket table), the W-4 remedy (one, or one per jurisdiction under a split),
 * and the nudge that turns one balance into two. Not rendered when it would be empty.
 */
export default function ActionCard({
  withholding,
  perCheck,
  remaining,
  goTo,
}: {
  withholding: WithholdingOut
  /** The combined remedy: the panel's display-only split of a positive balance over the checks left. */
  perCheck: number | null
  /** checks_total − checks_elapsed: a count. */
  remaining: number
  goTo?: TaxNavigate
}) {
  const headingId = useId()
  const split = withholding.jurisdictions
  const missing = withholding.brackets_missing_for_status
  const price = missing.length > 0
  const combinedRemedy = split === null && perCheck !== null
  // Under a split the remedies are the SERVER's per-jurisdiction figures; a refund's "0.00" and a
  // spent year's null ask for nothing.
  const legs: [WithholdingJurisdiction, string][] =
    split === null
      ? []
      : ([
          [split.federal, 'W-4 line 4c'],
          [split.state, 'DE 4'],
        ] as [WithholdingJurisdiction, string][]).filter(
          ([leg]) => leg.remedy_per_check !== null && Number(leg.remedy_per_check) > 0,
        )
  const remedy = combinedRemedy || legs.length > 0
  // Only while the split is missing: there is nothing to act on once it is done.
  const nudge = split === null
  if (!price && !remedy && !nudge) return null
  const heading = price ? 'To price this year' : remedy ? 'To close the gap' : 'Sharpen this estimate'
  return (
    <aside className="wio-act" aria-labelledby={headingId}>
      <h3 id={headingId}>{heading}</h3>
      {/* Not "those lines compute as 0": the engine REFUSES a year whose tables are missing. */}
      {price && (
        <div className="wio-act-price">
          <p className="wio-act-text">
            {`No ${missing.join(
              ', ',
            )} bracket table for this year’s filing status — the tax engine cannot price the year until they exist. Add them in Tax tables, or clone another year’s and edit the thresholds.`}
          </p>
          {goTo !== undefined && (
            <button type="button" className="button" onClick={() => goTo('tables')}>
              Open Tax tables
            </button>
          )}
        </div>
      )}
      {/* The shortfall as a per-check number, which is the shape W-4 line 4(c) takes. */}
      {combinedRemedy && (
        <>
          <p className="wio-act-main">
            Add <b>{formatCurrency(perCheck)}</b> per remaining paycheck
          </p>
          <p className="wio-act-meta">
            W-4 line 4c · {remaining} of {withholding.checks_total} checks left this year
          </p>
        </>
      )}
      {legs.map(([leg, form]) => (
        <Fragment key={form}>
          <p className="wio-act-main">
            Add <b>{formatCurrency(leg.remedy_per_check)}</b> per remaining paycheck
          </p>
          <p className="wio-act-meta">{form}</p>
        </Fragment>
      ))}
      {legs.length > 0 && (
        <p className="wio-act-meta">
          {remaining} of {withholding.checks_total} checks left this year
        </p>
      )}
      {nudge && (
        <p className={`wio-act-alt${price || remedy ? ' has-rule' : ''}`}>
          Enter the federal and state rates from a paystub on your{' '}
          <Link to="/paycheck">paycheck profile</Link> to split this balance by jurisdiction.
        </p>
      )}
    </aside>
  )
}
