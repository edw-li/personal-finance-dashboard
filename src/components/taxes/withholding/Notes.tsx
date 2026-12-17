import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import InfoHint from '../../InfoHint'
import type { WithholdingGrid, WithholdingOut } from '../../../types/api'
import { formatCurrency } from '../../../utils/format'
import type { TaxNavigate } from '../taxSections'
import { sentence } from './words'

const PROFILES = (
  <Link to="/paycheck?section=profiles">
    Paycheck profiles <span aria-hidden="true">→</span>
  </Link>
)

/**
 * The card's side findings in one register (2026-12-16 secondary tabs spec §1.7): a rule down the
 * side (accent, or amber for a warning), the sentence, an optional action at the right. Each shows
 * on the condition it always had; the list is not rendered when none does.
 */
export default function Notes({
  withholding,
  primaryGrid,
  partnerGrid,
  goTo,
}: {
  withholding: WithholdingOut
  primaryGrid: WithholdingGrid | null
  partnerGrid: WithholdingGrid | null
  goTo?: TaxNavigate
}) {
  const simulated = withholding.partner_source === 'simulated'
  const items: { key: string; warn?: boolean; text: ReactNode; action?: ReactNode }[] = []

  // One sentence, and only when it is real money: the trap is a THRESHOLD mismatch, so a negative
  // gap (over-withholding) is left in the payload and out of the copy.
  if (Number(withholding.additional_medicare_gap) > 0) {
    items.push({
      key: 'medicare',
      text: (
        <>
          <b>{`Additional Medicare gap ≈${formatCurrency(withholding.additional_medicare_gap)}`}</b>
          {': each employer withholds the 0.9% surtax only above $200,000 of its own wages, but this return owes it on its combined wages above a lower threshold — wages that stay under the per-employer line still leave this much unwithheld.'}
          <InfoHint text="Form 8959. Close it with a W-4 line 4(c) extra-withholding amount or a quarterly estimated payment." />
        </>
      ),
    })
  }
  // The start-date sentences (§W1): a check grid that leaves early checks out, fixed on Paycheck.
  if (primaryGrid?.early_checks_note != null) {
    items.push({ key: 'primary-start', warn: true, text: sentence(primaryGrid.early_checks_note), action: PROFILES })
  }
  if (simulated && withholding.partner_salary !== null && partnerGrid?.early_checks_note != null) {
    items.push({ key: 'partner-start', warn: true, text: sentence(partnerGrid.early_checks_note), action: PROFILES })
  }
  // The entered partner: the Inputs view owns those rows, and the totals already count them.
  if (withholding.partner_wages !== null && !simulated) {
    items.push({
      key: 'entered',
      text: (
        <>
          Your side is simulated from paycheck profiles; your partner&rsquo;s is entered. Edit all three in
          Inputs. Partner amounts are already counted once in each total above — don&rsquo;t add them again.
        </>
      ),
      action:
        goTo === undefined ? undefined : (
          <button type="button" className="button" onClick={() => goTo('inputs', { key: 'w2_fed_withholding', person: 'partner' })}>
            Open Inputs
          </button>
        ),
    })
  }
  // The vest income the inputs form must include — only without a reconciliation (a refused
  // year, an older payload), where nothing has checked the vest figure against the stored input.
  if ((withholding.reconciliation ?? null) === null && Number(withholding.vest.income_projected) > 0) {
    items.push({
      key: 'vests',
      text: `This year's vests imply ≈${formatCurrency(
        withholding.vest.income_projected,
      )} of W-2 income at vest prices — make sure your W-2 inputs in the Inputs view include it.`,
    })
  }
  if (items.length === 0) return null
  return (
    <ul className="wio-notes">
      {items.map((item) => (
        <li key={item.key} className={item.warn ? 'is-warn' : undefined}>
          <span className="wio-note-text">{item.text}</span>
          {item.action !== undefined && <span className="wio-note-act">{item.action}</span>}
        </li>
      ))}
    </ul>
  )
}
