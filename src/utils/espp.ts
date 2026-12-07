// ESPP plan rules the page applies BEFORE the server answers (2026-12-06 ESPP policy spec §2, §5,
// §7): the offering window's end, the half-cent guard on suggestion chips, the plan's rate range,
// the banner sentence and the room left under the $25k limit. Guards only — the server re-derives
// and re-checks everything it stores,
// and every displayed figure stays the server's. The Purchase model card's reset line is the
// server's own (it arrives in the modeler's `warnings`), so nothing here composes one. Nor is the
// first qualifying day here (rule H): it counts from the offering's first TRADING day, which only
// the server knows, so a new lot sends its box blank and reads the day back off the lot response.
import { compareDecimals, subtractDecimals } from '../sandbox/decimal'
import type { EsppResetBelow } from '../types/api'
import { formatCurrency, formatDate } from './format'

/** The same month and day `years` later; a Feb 29 lands on Feb 28 in a non-leap year. */
export function anniversary(iso: string, years: number): string {
  const [y, m, d] = iso.split('-')
  const year = Number(y) + years
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  const day = m === '02' && d === '29' && !leap ? '28' : d
  return `${year}-${m}-${day}`
}

/** True when two prices differ by MORE than half a cent: the server's own tolerance for a stored
 *  price against a stored close (spec §3, §4), so a suggestion chip never offers a no-op. */
export function differsByMoreThanHalfCent(a: string, b: string): boolean {
  const gap = subtractDecimals(a, b)
  const magnitude = gap.startsWith('-') ? gap.slice(1) : gap
  return compareDecimals(magnitude, '0.005') > 0
}

/** Spec §7's range, in the server's 422 words, so the client belts and the backstop agree. */
export const ESPP_RATE_RANGE = 'ESPP contributions are 1–25% of eligible pay — or 0 to not participate'

/** Spec §7's advisory under the paycheck profile's ESPP box. */
export const ESPP_RATE_ADVISORY =
  'Raise your rate in open enrollment for the next period; outside it you may lower it once per period. A change never moves your subscription price.'

/** "Purchase cost", not "cost basis" (spec §11): the lots table and the position strip show the
 *  price paid — the 1099-B's basis, which is not the tax basis. */
export const PURCHASE_COST_HINT =
  "What the 1099-B reports as basis. Your tax basis adds the sale's ordinary income — Form 8949 adjusts it; Form 3922 records the purchase."

/** A contribution rate on the HUMAN scale ("7" = 7%) inside the plan's range: 0 (not
 *  participating) or 1–25 (spec §7). The caller has already refused anything that is not a number. */
export function isPlanRate(percent: string): boolean {
  const value = percent.trim()
  if (compareDecimals(value, '0') === 0) return true
  return compareDecimals(value, '1') >= 0 && compareDecimals(value, '25') <= 0
}

/** The Summary banner's sentence (spec §5): what the watch saw, and whose rule decides. The
 *  server's modeler line is this sentence without the pointer at its end. */
export function resetWatchSentence(ticker: string | null, below: EsppResetBelow): string {
  return `${ticker ?? 'The quote'} ${formatCurrency(below.quote)} is below your ${formatCurrency(
    below.subscription_price,
  )} subscription price. If the ${formatDate(below.purchase_date)} purchase closes below it, the plan's reset rule may move you to the next offering — check your plan's price-reset page.`
}

/** The room a §423 figure leaves (the modeler's `remaining_25k`, a period's `unused_25k`), never
 *  printed negative. A RECORDED purchase is a fact and counts in full (2026-12-06 spec §6), so one
 *  over the $25k limit takes the server's room below zero: then nothing is left, and the overage is
 *  that figure's own magnitude — a sign dropped, never a sum. */
export function limitRoom(room: string): { left: string; over: string | null } {
  const sign = compareDecimals(room, '0')
  if (sign > 0) return { left: room, over: null }
  // Below zero the text leads with its minus (a plain wire decimal), so the magnitude is the rest.
  return { left: '0', over: sign < 0 ? room.trim().slice(1) : null }
}
