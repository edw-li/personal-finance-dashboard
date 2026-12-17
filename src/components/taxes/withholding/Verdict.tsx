import { parseFigure } from '../../figure'
import InfoHint from '../../InfoHint'
import RollingFigure from '../../RollingFigure'
import type { WithholdingGrid, WithholdingJurisdiction, WithholdingOut } from '../../../types/api'
import { formatCurrency, formatCurrencyWhole, formatPct } from '../../../utils/format'
import { balanceFace } from '../withholdingTrack'
import Track from './Track'
import { BALANCE_HINT, PAYROLL_HINT, TAX_HINT, WITHHOLDING_HINT } from './words'

/**
 * The balance as the answer (2026-12-16 secondary tabs spec §1.2): the figure the balance tile
 * printed — the server's string, unsigned — drawn large with a small `$` and small cents
 * (RollingFigure's quiet marks), then the words in the balance's tone with its glyph. "—" with
 * "no liability to compare" in neutral ink when the engine refused the year.
 */
export function VerdictLine({ balance, hint }: {
  balance: string | null
  /** A hint after the words: the tax total's, on a refused year, where no legend carries it. */
  hint?: string
}) {
  const face = balanceFace(balance)
  const text = formatCurrency(face.amount === null ? null : Math.abs(face.amount))
  const figure = parseFigure(text)
  return (
    <p className="wio-verdict">
      <span className="wio-fig">
        {figure === null ? text : <RollingFigure figure={figure} text={text} still={false} />}
      </span>
      <span className={`wio-words${face.tone === 'neutral' ? '' : ` delta-${face.tone}`}`}>
        {face.direction !== undefined && (
          <span className="wio-glyph" aria-hidden="true">
            {face.direction === 'up' ? '▲' : '▼'}
          </span>
        )}
        {face.words}
        {hint !== undefined && <InfoHint text={hint} />}
      </span>
    </p>
  )
}

/** The combined answer (spec §1.2, §1.3): kicker, verdict, the one-line sum, and the track. */
export function CombinedAnswer({
  withholding,
  effectiveRate,
}: {
  withholding: WithholdingOut
  effectiveRate?: string | null
}) {
  const { liability_total: liability, total } = withholding
  // The Projected tax tile's second line, as it read (2026-09-25 polish spec §4.4); no parenthesis
  // when the page passes no rate.
  const rate =
    effectiveRate === undefined
      ? null
      : effectiveRate === null
        ? 'not computed'
        : `${formatPct(effectiveRate, { signed: false })} effective`
  return (
    <>
      <p className="wio-kicker">
        Projected balance
        <InfoHint text={BALANCE_HINT} />
      </p>
      <VerdictLine balance={withholding.balance_projected} hint={liability === null ? TAX_HINT : undefined} />
      {liability === null ? (
        // Refused (spec §1.3): no tax to subtract from, so the withholding alone, with its hint.
        <p className="wio-sub">
          <b>{formatCurrency(total.projected)}</b> projected withholding · {formatCurrencyWhole(total.ytd)} so far
          <InfoHint text={WITHHOLDING_HINT} />
        </p>
      ) : (
        <p className="wio-sub">
          <b>{formatCurrency(liability)}</b> projected tax{rate === null ? '' : ` (${rate})`} −{' '}
          <b>{formatCurrency(total.projected)}</b> projected withholding
        </p>
      )}
      <Track
        label="Projected tax against projected withholding"
        liability={liability}
        ytd={total.ytd}
        projected={total.projected}
        balance={withholding.balance_projected}
        harbor={withholding.safe_harbor}
        harborLead="Safe harbor (approx.)"
        taxLabel="Projected tax"
        taxHint={TAX_HINT}
        projectedHint={WITHHOLDING_HINT}
      />
    </>
  )
}

/** One jurisdiction's column: its title and hint, its verdict, its own track (spec §1.4). */
function Leg({
  title,
  leg,
  form,
  hint,
  taxLabel,
  trackLabel,
}: {
  title: string
  leg: WithholdingJurisdiction
  form: string
  hint: string
  taxLabel: string
  trackLabel: string
}) {
  return (
    <div className="wio-leg">
      <h3 className="wio-leg-title">
        {title}
        <InfoHint text={`${hint} Fix a shortfall on ${form}.`} />
      </h3>
      <VerdictLine balance={leg.balance} />
      <Track
        label={trackLabel}
        liability={leg.liability}
        ytd={leg.withheld_ytd}
        projected={leg.withheld_projected}
        balance={leg.balance}
        harbor={leg.safe_harbor}
        harborLead="Safe harbor"
        taxLabel={taxLabel}
      />
    </div>
  )
}

/**
 * The answer under the jurisdiction split (spec §1.4): a federal balance and a California one can
 * point opposite ways, so two verdicts lead, each with its own track.
 */
export function SplitAnswer({ split }: { split: NonNullable<WithholdingOut['jurisdictions']> }) {
  return (
    <>
      <p className="wio-kicker">Projected balance by jurisdiction</p>
      <div className="wio-legs">
        <Leg
          title="Federal"
          leg={split.federal}
          form="W-4 line 4c"
          hint="Federal income tax — including capital gains and the NIIT — minus what will be withheld for it."
          taxLabel="Federal tax"
          trackLabel="Federal tax against federal withholding"
        />
        <Leg
          title="California"
          leg={split.state}
          form="DE 4"
          hint="California income tax minus what will be withheld for it."
          taxLabel="California tax"
          trackLabel="California tax against California withholding"
        />
      </div>
    </>
  )
}

/**
 * The facts under the answer (spec §1.2, §1.4): the payroll and combined lines under a split, the
 * check count with the vest income, and the partner's figures in today's words.
 */
export function Facts({
  withholding,
  partnerGrid,
}: {
  withholding: WithholdingOut
  partnerGrid: WithholdingGrid | null
}) {
  const split = withholding.jurisdictions
  const combined = balanceFace(withholding.balance_projected)
  const simulated = withholding.partner_source === 'simulated'
  const leg = withholding.partner_salary
  return (
    <>
      {split !== null && (
        <>
          {/* Informational: payroll tax is withheld at statutory rates, so there is no balance
              to act on and no form to act on it with. */}
          <p className="wio-facts">
            Payroll taxes <b>{formatCurrency(split.payroll.withheld_projected)}</b> withheld ·{' '}
            {formatCurrencyWhole(split.payroll.liability)} owed
            <InfoHint text={PAYROLL_HINT} />
          </p>
          {/* The combined figures keep a line of their own: they are what the calendar prices
              its estimated payments with, and what the year as a whole comes to. */}
          <p className="wio-facts">
            {`Combined: ${formatCurrency(withholding.liability_total)} tax · ${formatCurrency(
              withholding.total.projected,
            )} projected withholding · ${formatCurrency(
              combined.amount === null ? null : Math.abs(combined.amount),
            )} ${combined.words}`}
          </p>
        </>
      )}
      <p className="wio-facts">
        {/* The combined legend says what is withheld so far; under a split only the legs' legends
            do, so the household figure keeps its clause here. */}
        {`${split === null ? '' : `${formatCurrency(withholding.total.ytd)} withheld so far · `}${
          withholding.checks_elapsed
        } of ${withholding.checks_total} checks · vest income so far ${formatCurrency(withholding.vest.income_ytd)}`}
      </p>
      {/* Read-only on purpose: the Inputs view edits these rows, and a second editor here would be
          two write paths racing over one row. Simulated mode shows the leg the server computed. */}
      {withholding.partner_wages !== null && (
        <p className="wio-facts wio-facts-partner">
          Includes {partnerGrid?.name ?? 'your partner'}{' '}
          <span className="badge">{simulated ? 'simulated' : 'entered, not simulated'}</span>{' '}
          <span className="wio-fact">
            W-2 wages <b>{formatCurrency(withholding.partner_wages)}</b>
          </span>
          {simulated ? (
            <>
              {' · '}
              <span className="wio-fact">
                Withheld so far <b>{formatCurrency(leg === null ? null : leg.ytd)}</b>
              </span>
              {' · '}
              {/* NOT "Projected withholding": that names the household total. */}
              <span className="wio-fact">
                Projected for the year <b>{formatCurrency(leg === null ? null : leg.projected)}</b>
              </span>
            </>
          ) : (
            <>
              {' · '}
              <span className="wio-fact">
                Federal withheld{' '}
                <b>
                  {withholding.partner_withheld_fed === null
                    ? 'not entered'
                    : formatCurrency(withholding.partner_withheld_fed)}
                </b>
              </span>
              {' · '}
              <span className="wio-fact">
                State withheld{' '}
                <b>
                  {withholding.partner_withheld_state === null
                    ? 'not entered'
                    : formatCurrency(withholding.partner_withheld_state)}
                </b>
              </span>
            </>
          )}
        </p>
      )}
    </>
  )
}
