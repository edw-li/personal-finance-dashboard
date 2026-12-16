import type { TaxYearOut } from '../../types/api'

/** The newest year in the list. The router already orders by year; reducing makes callers
 *  independent of that. */
export function latestTaxYear(years: TaxYearOut[]): TaxYearOut | undefined {
  return years.length === 0 ? undefined : years.reduce((a, b) => (b.year > a.year ? b : a))
}

/**
 * The year a bare /taxes opens on: the newest year that has any inputs.
 *
 * The newest year is not always the one being worked on. Next year's tax tables are published
 * (and entered here) months before that year has a single input, and a page that opens on it
 * shows a return of zeros while the year in progress sits one chip to the left. `input_count`
 * rides the year list the page already loads, so the rule costs no request. Once the newer
 * year gets its first input it becomes the default by the same rule.
 *
 * A book where no year has inputs yet falls back to the newest year, which is what a first
 * setup wants. A year named by a link (?year=) or picked from the chips is not this function's
 * business: both still win.
 */
export function defaultTaxYear(years: TaxYearOut[]): TaxYearOut | undefined {
  return latestTaxYear(years.filter((y) => y.input_count > 0)) ?? latestTaxYear(years)
}
