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
  UnvestedGrantOut,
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
 *  only needs the two counts and the server's verdict. `today`, when given, is what the grant
 *  holds in today's units, said beside a pre-split count ("holds 400 (4,000 today)"). */
export function rsuCheckText(
  check: Pick<RsuCheckOut, 'expected_shares' | 'shares' | 'status'>,
  today: number | null = null,
): string {
  const expected = formatShares(check.expected_shares)
  const inToday = today === null ? '' : ` (${formatShares(today)} today)`
  if (check.status === 'match') return `${expected} RSUs${inToday} — matches`
  const gap = Math.abs(check.shares - check.expected_shares)
  return `Statement math says ${expected} RSUs; this grant holds ${formatShares(check.shares)}${inToday} — differs by ${formatShares(gap)}`
}

/** A grant the statement form is about to save, in the STATEMENT's units: the form is copied
 *  from the statement, so it answers in the numbers just typed. The preview speaks today's units
 *  (what Save will store), and today's = statement × split, so the division is exact. Without a
 *  target value there is no statement math to check, and the line makes no claim. */
export function previewGrantText(grant: ReviewGrantPreviewOut, split: number): string {
  if (grant.expected_shares === null || grant.shares_status === null) {
    return `${grant.label}: ${formatShares(statementShares(grant.shares, split))} RSUs`
  }
  const check = { expected_shares: grant.expected_shares, shares: grant.shares, status: grant.shares_status }
  return `${grant.label}: ${rsuCheckText(statementRsuCheck(check, split))}`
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

/** A count of today's shares in a statement's units — a pre-split statement printed one share
 *  for every `split` shares today. Exact for every count a pre-split statement is checked
 *  against: a grant older than the split vests in whole statement shares (its vest_quantum IS
 *  the split), so each such count is a multiple of it. */
export function statementShares(todays: number, split: number): number {
  return todays / split
}

/** A grant's RSU check in a statement's units (`split`): the server's counts are today's. */
export function statementRsuCheck(
  check: Pick<RsuCheckOut, 'expected_shares' | 'shares' | 'status'>,
  split: number,
): Pick<RsuCheckOut, 'expected_shares' | 'shares' | 'status'> {
  return {
    expected_shares: statementShares(check.expected_shares, split),
    shares: statementShares(check.shares, split),
    status: check.status,
  }
}

/** A saved grant's RSU check as its review's detail says it: in the statement's units, and for a
 *  pre-split statement with the grant's own count in today's units beside it — the units of the
 *  grant line it sits under ("4,000 sh"), so the two never read as a contradiction. */
export function savedRsuCheckText(check: Pick<RsuCheckOut, 'expected_shares' | 'shares' | 'status'>, split: number): string {
  return rsuCheckText(statementRsuCheck(check, split), split > 1 ? check.shares : null)
}

/** How the server names a grant it left out of the unvested sum because the vest engine refuses
 *  its stored row (comp_calc: a hand-edited grant the writer would never have saved). */
const UNSCHEDULABLE = ' (cannot be scheduled)'

/** The grants an incomplete unvested check left out, by why: an `undated` grant may have been
 *  made either side of the statement's date and needs its grant date; an `unschedulable` one
 *  (named without the server's suffix) has vesting the engine refuses — a date would not help. */
export function leftOutGrants(check: Pick<UnvestedCheckOut, 'undated_grants'>): { undated: string[]; unschedulable: string[] } {
  const undated: string[] = []
  const unschedulable: string[] = []
  for (const name of check.undated_grants) {
    if (name.endsWith(UNSCHEDULABLE)) unschedulable.push(name.slice(0, -UNSCHEDULABLE.length))
    else undated.push(name)
  }
  return { undated, unschedulable }
}

/** What an incomplete check asks for, a remedy per reason (leftOutGrants). */
function incompleteText(check: UnvestedCheckOut): string {
  const { undated, unschedulable } = leftOutGrants(check)
  const asks: string[] = []
  if (undated.length > 0) {
    asks.push(
      undated.length === 1
        ? `Add a grant date to ${andList(undated)} to check this`
        : `Add grant dates to ${andList(undated)} to check this`,
    )
  }
  if (unschedulable.length > 0) {
    const fix =
      unschedulable.length === 1
        ? `${unschedulable[0]}'s vesting on the grants card`
        : `the vesting of ${andList(unschedulable)} on the grants card`
    asks.push(asks.length === 0 ? `Fix ${fix}` : `fix ${fix}`)
  }
  return asks.join('; ')
}

/** The stated total unvested against the schedule's own count on the statement's date, in the
 *  STATEMENT's units: a pre-split statement's `split` divides the dashboard's count and the gap,
 *  and `stated` — the statement's own figure — is quoted as written ("statement 121 sh"), never
 *  as the 1,210 today's-units count the server compared. An incomplete check names the grants
 *  left out of the sum instead of a number — any figure printed would be a confident wrong one —
 *  with what each needs (incompleteText). */
export function unvestedCheckText(check: UnvestedCheckOut, split = 1, stated: string | null = null): string {
  const on = formatDate(check.as_of)
  if (check.status === 'incomplete') return incompleteText(check)
  const statement = formatShares(stated ?? statementShares(check.stated_shares, split))
  if (check.status === 'match') return `${statement} sh unvested on ${on} — matches`
  return (
    `Dashboard ${formatShares(statementShares(check.dashboard_shares, split))} sh vs statement ${statement} sh ` +
    `on ${on} — differs by ${formatShares(statementShares(Math.abs(check.difference), split))}`
  )
}

/** One grant's share of the unvested total, in the statement's units (`split`). */
export function unvestedPartText(part: UnvestedGrantOut, split = 1): string {
  return `${part.label}: ${formatShares(statementShares(part.unvested_shares, split))} sh unvested`
}

/** The note a pre-split statement's checks carry, so its counts are never read as today's. */
export function preSplitNote(split: number): string {
  return `Pre-split statement — its counts are quoted as printed: 1 statement share = ${formatShares(split)} shares today.`
}

export type CheckTone = 'ok' | 'warn' | 'incomplete' | 'none'

/**
 * Every check of a saved review in one table cell. A difference outranks everything (it is the
 * one thing to act on) and the FIRST is named, in the statement's reading order — grants, then
 * annual pay, then the unvested total — which is the order the user would re-read the document
 * in. Then "Add grant dates" when the unvested check is waiting on them ("Fix grant vesting"
 * when it waits on a grant the engine cannot schedule); then "✓ Matches" when
 * at least one check ran and all agreed; and "—" for a review that states nothing to check.
 *
 * A gap is sized as the detail it points to sizes it: a pre-split statement's in its own units,
 * today's divided by the split — and named "Pre-split", because the stated column beside the
 * cell counts today's shares.
 */
export function reviewCheckSummary(review: CompEventOut): { tone: CheckTone; text: string } {
  const split = review.split_factor
  const preSplit = split > 1
  const rsuOff = review.rsu_checks.find((c) => c.status === 'differs')
  if (rsuOff !== undefined) {
    const gap = statementShares(Math.abs(rsuOff.shares - rsuOff.expected_shares), split)
    return { tone: 'warn', text: `△ ${preSplit ? 'Pre-split RSU count' : 'RSU count'} differs by ${formatShares(gap)} — see grants` }
  }
  if (review.annual_pay_status === 'differs' && review.stated_annual_pay !== null) {
    const gap = Math.abs(Number(review.annual_pay) - Number(review.stated_annual_pay))
    return { tone: 'warn', text: `△ Annual pay differs by ${formatCurrencyWhole(gap)}` }
  }
  const unvested = review.unvested_check
  if (unvested?.status === 'differs') {
    const gap = statementShares(Math.abs(unvested.difference), split)
    return { tone: 'warn', text: `△ ${preSplit ? 'Pre-split unvested' : 'Unvested'} differs by ${formatShares(gap)} sh — see grants` }
  }
  if (unvested?.status === 'incomplete') {
    const { undated, unschedulable } = leftOutGrants(unvested)
    const text =
      unschedulable.length === 0 ? 'Add grant dates' : undated.length === 0 ? 'Fix grant vesting' : 'Add grant dates, fix vesting'
    return { tone: 'incomplete', text }
  }
  const ran = review.rsu_checks.length > 0 || review.annual_pay_status !== null || unvested !== null
  return ran ? { tone: 'ok', text: '✓ Matches' } : { tone: 'none', text: '—' }
}
