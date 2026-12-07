// Pure words for comp reviews and their grants (2026-12-06 comp review statements spec §8): the
// names the statements use, the vesting presets, and every check sentence. The reviews table,
// the statement form and the grants card all speak through here, so one check reads the same
// wherever it is shown.
//
// Status is never colour-only (the house accessibility rule): a passing check says "matches"
// and a failing one says "differs by" and how much, so the sentence alone carries the verdict
// and the ✓ / △ glyphs and tones only repeat it.
import type {
  CheckStatus,
  CompEventOut,
  GrantKind,
  ReviewCycle,
  ReviewGrantPreviewOut,
  RsuCheckOut,
  UnvestedCheckOut,
} from '../../types/api'
import { formatCurrencyWhole, formatDate, formatShares } from '../../utils/format'

// "Focal", not "refresh": the statements call the yearly grant a focal grant, and the form is
// copied from a statement. The stored value stays `refresh` (the column predates the word).
export const KIND_LABELS: Record<GrantKind, string> = {
  new_hire: 'New hire',
  refresh: 'Focal',
  special: 'Special',
}
// Select order: the focal grant first — nearly every review carries one.
export const KINDS: GrantKind[] = ['refresh', 'special', 'new_hire']

export const CYCLE_LABELS: Record<ReviewCycle, string> = {
  standard: 'Standard focal',
  accelerated: 'Accelerated focal',
  off_cycle: 'Off-cycle',
}
export const CYCLES: ReviewCycle[] = ['standard', 'accelerated', 'off_cycle']

/** The reviews table's badge: only the unusual cycles get one — a badge on every standard
 *  focal would be noise the eye learns to skip, and then it skips the accelerated one too. */
export function cycleBadge(cycle: ReviewCycle): string | null {
  return cycle === 'accelerated' ? 'Accelerated' : cycle === 'off_cycle' ? 'Off-cycle' : null
}

/** A grant named in a sentence — "the FY29 new hire grant" — once: a label that already ends in
 *  the word (the seed chips suggest "<review> grant", spec §3) is not given a second one. */
export function grantName(label: string): string {
  const name = label.trim()
  return /\bgrant$/i.test(name) ? name : `${name} grant`
}

// The vesting shapes the statements use (spec §2.2): the cliff is the FIRST vest's fraction and
// the step every later quarter's. The kind no longer implies one — a special grant can vest over
// two years while the focal beside it vests over four — so the grant carries its own.
export type PresetId = 'quarterly_4y' | 'cliff_1y' | 'quarterly_2y' | 'custom'
export const VESTING_PRESETS: Record<Exclude<PresetId, 'custom'>, { label: string; cliff: string; step: string }> = {
  quarterly_4y: { label: '4 years, quarterly', cliff: '0.0625', step: '0.0625' },
  cliff_1y: { label: '1-year cliff, then quarterly', cliff: '0.25', step: '0.0625' },
  quarterly_2y: { label: '2 years, quarterly', cliff: '0.125', step: '0.125' },
}

/** The Vesting select's options — the presets in the statements' words, then Custom — shared by
 *  the statement form's grant rows and the grants card, so the two read alike. */
export const PRESET_OPTIONS: { id: PresetId; label: string }[] = [
  ...Object.entries(VESTING_PRESETS).map(([id, preset]) => ({ id: id as PresetId, label: preset.label })),
  { id: 'custom', label: 'Custom' },
]

/** The preset a stored cliff/step pair is, else 'custom'. */
export function presetFor(cliff: string, step: string): PresetId {
  // Number() compares two short decimal strings ("0.25" vs "0.2500"), display-only and exact here.
  const c = Number(cliff)
  const s = Number(step)
  for (const [id, preset] of Object.entries(VESTING_PRESETS)) {
    if (Number(preset.cliff) === c && Number(preset.step) === s) return id as PresetId
  }
  return 'custom'
}

// Undated reviews sort as January 1 of their focal year: before that year's first dated one,
// which is where a review its statement gave no date for most plausibly sat.
const orderKey = (review: CompEventOut) => review.base_effective_date ?? `${review.focal_year}-01-01`

/** Reviews in the order they took effect — the reviews table's rows and the total-comp chart's
 *  bars, one rule for both. The router orders the feed too, but each view owns its own order
 *  rather than trusting it (trendOption's reasoning); ISO dates order as strings, and id breaks a
 *  same-day tie. A sorted COPY: the feed is the page's and is never reordered under it. */
export function sortReviews(reviews: readonly CompEventOut[]): CompEventOut[] {
  return [...reviews].sort((a, b) => {
    const [ka, kb] = [orderKey(a), orderKey(b)]
    return ka < kb ? -1 : ka > kb ? 1 : a.id - b.id
  })
}

/** "A", "A and B", "A, B and C". */
function andList(words: readonly string[]): string {
  if (words.length <= 1) return words.join('')
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
}

/** One grant's RSU count against the statement's own arithmetic, ceil(value ÷ price). The
 *  caller picks the units — the form speaks the statement's, a saved grant today's — so this
 *  only needs the two counts and the server's verdict. */
export function rsuCheckText(check: Pick<RsuCheckOut, 'expected_shares' | 'shares' | 'status'>): string {
  const expected = formatShares(check.expected_shares)
  if (check.status === 'match') return `${expected} RSUs — matches`
  const gap = Math.abs(check.shares - check.expected_shares)
  return `Statement math says ${expected} RSUs; this grant holds ${formatShares(check.shares)} — differs by ${formatShares(gap)}`
}

/** A grant the statement form is about to save, in the STATEMENT's units: the form is copied
 *  from the statement, so it answers in the numbers just typed. The preview speaks today's units
 *  (what Save will store), and today's = statement × split, so the division is exact. Without a
 *  target value there is no statement math to check, and the line makes no claim. */
export function previewGrantText(grant: ReviewGrantPreviewOut, split: number): string {
  if (grant.expected_shares === null || grant.shares_status === null) {
    return `${grant.label}: ${formatShares(grant.shares / split)} RSUs`
  }
  const check = { expected_shares: grant.expected_shares / split, shares: grant.shares / split, status: grant.shares_status }
  return `${grant.label}: ${rsuCheckText(check)}`
}

/** Where a previewed grant starts vesting and for how many dates — the term, as the grants card
 *  counts it. */
export function previewVestText(grant: ReviewGrantPreviewOut): string {
  const n = grant.vest_count
  return `First vest ${formatDate(grant.first_vest_date)} · ${n} ${n === 1 ? 'vest' : 'vests'}`
}

/** What the live checks still wait for, the boxes named in the form's order. */
export function checksWaitText(missing: readonly string[]): string {
  return `Checks start when the ${andList(missing)} ${missing.length === 1 ? 'is' : 'are'} filled.`
}

/** The review's annual pay (new base + focal grants) against the statement's figure. Whole
 *  dollars, as statements print it; the server's tolerance is a dollar, so two figures it calls
 *  different never round to the same whole dollar. Null status = nothing stated, no claim. */
export function annualPayText(annualPay: string, status: CheckStatus | null, stated?: string | null): string {
  const figure = formatCurrencyWhole(annualPay)
  if (status === 'match') return `${figure} — matches the statement`
  if (status === 'differs' && stated != null) {
    // Number() is display-only: a gap the server already judged, printed in whole dollars.
    const gap = Math.abs(Number(annualPay) - Number(stated))
    return `${figure} — the statement says ${formatCurrencyWhole(stated)} (differs by ${formatCurrencyWhole(gap)})`
  }
  return figure
}

/** The stated total unvested against the schedule's own count on the statement's date. An
 *  incomplete check names the undated grants instead of a number: those are left out of the
 *  sum, so any figure printed would be a confident wrong one. */
export function unvestedCheckText(check: UnvestedCheckOut): string {
  const on = formatDate(check.as_of)
  if (check.status === 'incomplete') {
    const names = andList(check.undated_grants)
    return check.undated_grants.length === 1
      ? `Add a grant date to ${names} to check this`
      : `Add grant dates to ${names} to check this`
  }
  if (check.status === 'match') return `${formatShares(check.stated_shares)} sh unvested on ${on} — matches`
  return (
    `Dashboard ${formatShares(check.dashboard_shares)} sh vs statement ${formatShares(check.stated_shares)} sh ` +
    `on ${on} — differs by ${formatShares(Math.abs(check.difference))}`
  )
}

export type CheckTone = 'ok' | 'warn' | 'incomplete' | 'none'

/**
 * Every check of a saved review in one table cell. A difference outranks everything (it is the
 * one thing to act on) and the FIRST is named, in the statement's reading order — grants, then
 * annual pay, then the unvested total — which is the order the user would re-read the document
 * in. Then "Add grant dates" when the unvested check is waiting on them; then "✓ Matches" when
 * at least one check ran and all agreed; and "—" for a review that states nothing to check.
 */
export function reviewCheckSummary(review: CompEventOut): { tone: CheckTone; text: string } {
  const rsuOff = review.rsu_checks.find((c) => c.status === 'differs')
  if (rsuOff !== undefined) {
    const gap = Math.abs(rsuOff.shares - rsuOff.expected_shares)
    return { tone: 'warn', text: `△ RSU count differs by ${formatShares(gap)} — see grants` }
  }
  if (review.annual_pay_status === 'differs' && review.stated_annual_pay !== null) {
    const gap = Math.abs(Number(review.annual_pay) - Number(review.stated_annual_pay))
    return { tone: 'warn', text: `△ Annual pay differs by ${formatCurrencyWhole(gap)}` }
  }
  const unvested = review.unvested_check
  if (unvested?.status === 'differs') {
    return { tone: 'warn', text: `△ Unvested differs by ${formatShares(Math.abs(unvested.difference))} sh — see grants` }
  }
  if (unvested?.status === 'incomplete') return { tone: 'incomplete', text: 'Add grant dates' }
  const ran = review.rsu_checks.length > 0 || review.annual_pay_status !== null || unvested !== null
  return ran ? { tone: 'ok', text: '✓ Matches' } : { tone: 'none', text: '—' }
}
