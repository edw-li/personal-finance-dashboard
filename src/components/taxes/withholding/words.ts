// "Will I owe?"'s shared words (2026-12-16 secondary tabs spec §1): the hints its tiles used to carry,
// now on the answer's kicker, legend and facts, and the sentence formatter the notes and the
// disclosure share. The sentences are today's, word for word.

/** The balance's hint, on the answer's kicker (it was the Projected balance tile's). */
export const BALANCE_HINT = 'Liability minus projected withholding — positive means withholding falls short.'

/** The tax total's hint, beside the legend's "Projected tax" (it was the Projected tax tile's). */
export const TAX_HINT =
  'The tax engine’s total on your typed inputs — enter full-year figures, including paychecks and vests still to come.'

/** The withholding's hint, on the legend's "Projected for the year" key (the Projected withholding tile's). */
export const WITHHOLDING_HINT =
  'Salary checks at your all-in withholding %, RSU vests at 22% federal + 10.23% CA and W-2 bonuses at 22% + 6.6%, plus the FICA on both.'

/** The payroll line's hint under the jurisdiction split (the Payroll taxes tile's). */
export const PAYROLL_HINT =
  'Medicare, Social Security and CA SDI, withheld by payroll at statutory rates — informational: there is no form to change.'

// The W1 sentence for a partial year (2026-09-23 spec §W1), in the disclosure once a grid has a start.
export const PROFILE_BY_DATE_NOTE =
  'Each check is priced by the paycheck profile in force on its date. For a raise or a new job, add a profile with its start date.'

/**
 * Server warning fragments arrive lowercase and unpunctuated ("partner checks before their first
 * profile's effective date use that profile"); the card prints them as sentences. A formatter at
 * the render site — never a rewrite of the payload (2026-09-13 polish spec §14; audit C4).
 */
export function sentence(fragment: string): string {
  const text = fragment.trim()
  if (text === '') return text
  const capitalised = text.charAt(0).toUpperCase() + text.slice(1)
  return /[.!?…]$/.test(capitalised) ? capitalised : `${capitalised}.`
}
