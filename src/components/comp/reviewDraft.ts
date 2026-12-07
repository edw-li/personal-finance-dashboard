// The comp review form's draft and its conversions to the wire (2026-12-06 comp review statements
// spec §8.2). Every box is held as the raw text the user typed — the house Record<field, string>
// posture — and turned into a request body only here, so the rules that matter (which column is
// money, which keeps four decimals, what a blank box means) are pure and tested on their own and
// the form component only renders.
import type {
  CompEventCreate,
  CompEventOut,
  CompEventUpdate,
  GrantKind,
  ReviewCycle,
  ReviewGrantIn,
  ReviewIn,
} from '../../types/api'
import { canonicalAmount } from '../../utils/amount'
import { isPlainDecimal, shiftPoint } from '../../utils/percent'
import { VESTING_PRESETS, presetFor } from './reviewFormat'
import type { PresetId } from './reviewFormat'

export interface ReviewDraft {
  label: string
  cycle: ReviewCycle
  level: string
  current_base: string
  new_base: string
  base_effective_date: string
  /** The equity effective date. */
  grant_date: string
  /** The statement's conversion price, in statement units. */
  grant_price: string
  /** The statement counts shares from before a stock split. */
  pre_split: boolean
  /** 1 statement share = N shares today; read only while pre_split. */
  split_factor: string
  /** The focal grant's RSUs (statement units) — an edit-only box: a new review sums its rows. */
  refresh_rsus: string
  stated_annual_pay: string
  unvested_rsus: string
  unvested_value: string
  unvested_as_of: string
  notes: string
}

export const EMPTY_DRAFT: ReviewDraft = {
  label: '',
  cycle: 'standard',
  level: '',
  current_base: '',
  new_base: '',
  base_effective_date: '',
  grant_date: '',
  grant_price: '',
  pre_split: false,
  split_factor: '',
  refresh_rsus: '',
  stated_annual_pay: '',
  unvested_rsus: '',
  unvested_value: '',
  unvested_as_of: '',
  notes: '',
}

// The router's fence for the factor (app/api/comp.py), refused here rather than spent on a 422.
const SPLIT_MAX = 1000

/** The server's own quantized strings, verbatim: nothing is reformatted on the way into a box
 *  whose contents are about to be sent back. */
export function draftFromReview(review: CompEventOut): ReviewDraft {
  return {
    label: review.label,
    cycle: review.cycle,
    level: review.level ?? '',
    current_base: review.current_base,
    new_base: review.new_base ?? '',
    base_effective_date: review.base_effective_date ?? '',
    grant_date: review.grant_date ?? '',
    grant_price: review.grant_price ?? '',
    pre_split: review.split_factor > 1,
    split_factor: review.split_factor > 1 ? String(review.split_factor) : '',
    refresh_rsus: review.refresh_rsus ?? '',
    stated_annual_pay: review.stated_annual_pay ?? '',
    unvested_rsus: review.unvested_rsus ?? '',
    unvested_value: review.unvested_value ?? '',
    unvested_as_of: review.unvested_as_of ?? '',
    notes: review.notes ?? '',
  }
}

// TWO belts, split by the COLUMN'S SCALE (the app-wide kind rule, EventsPanel's before this):
// the bases, the annual pay and the unvested value are Numeric(12,2), their boxes kind="money",
// so "=" evaluates exactly as the box does. The share counts (Numeric(12,4)) and the conversion
// price (Numeric(14,4)) keep MORE than two decimals and the evaluator quantizes to 2dp — an
// evaluated "=1/8" would commit 0.13 where 0.125 was meant — so their belt never evaluates and
// leaves "=" text verbatim for the server's 422 to answer. A blank box is null on both.
export function money(text: string): string | null {
  const trimmed = text.trim()
  return trimmed === '' ? null : canonicalAmount(trimmed)
}

export function fine(text: string): string | null {
  const trimmed = text.trim()
  return trimmed === '' ? null : canonicalAmount(trimmed, { expressions: false })
}

const date = (text: string): string | null => (text === '' ? null : text)

/** The split factor a valid draft sends: 1 for a statement already in today's shares. */
export function splitOf(draft: ReviewDraft): number {
  return draft.pre_split ? Number(draft.split_factor.trim()) : 1
}

/** The review's columns, shared by the create and the edit body. */
export function reviewFields(draft: ReviewDraft): Omit<CompEventCreate, 'focal_year' | 'refresh_rsus'> {
  return {
    label: draft.label.trim(),
    cycle: draft.cycle,
    level: draft.level.trim() || null,
    base_effective_date: date(draft.base_effective_date),
    grant_date: date(draft.grant_date),
    // Required (validateReview), so never blank here; the belt still canonicalizes a submit
    // that arrived without a blur ("$100,500" must not reach a Decimal column).
    current_base: canonicalAmount(draft.current_base.trim()),
    new_base: money(draft.new_base),
    unvested_rsus: fine(draft.unvested_rsus),
    unvested_value: money(draft.unvested_value),
    unvested_as_of: date(draft.unvested_as_of),
    grant_price: fine(draft.grant_price),
    split_factor: splitOf(draft),
    stated_annual_pay: money(draft.stated_annual_pay),
    // Free text, the one nullable column that is not a number: plain '' -> null.
    notes: draft.notes.trim() || null,
  }
}

/**
 * The PATCH body: the FULL row (Task 4 review M6's binding, kept from the focal-history form) —
 * the router validates the MERGED review, so a delta would 422 on a stored field the form never
 * touched — and every nullable column a blank box CLEARS travels as an explicit null.
 *
 * The focal year has no box: it is the calendar year the review took effect, which is what the
 * server derives on create. So it travels ONLY when an edit moves the effective date into
 * another year, and is left out otherwise — a notes-only edit, a same-year date fix, a cleared
 * date all keep the stored year. Re-derived on every PATCH, it would rename a review whose year
 * is not its date's (an imported "FY31" dated 2030: the next import then adds a second one) and
 * move the first vests of the grants it seeds.
 */
export function reviewUpdateBody(draft: ReviewDraft, stored: CompEventOut): CompEventUpdate {
  const yearOf = (iso: string | null) => (iso === null || iso === '' ? null : Number(iso.slice(0, 4)))
  const year = yearOf(draft.base_effective_date)
  return {
    ...reviewFields(draft),
    ...(year !== null && year !== yearOf(stored.base_effective_date) ? { focal_year: year } : {}),
    refresh_rsus: fine(draft.refresh_rsus),
  }
}

/** A refusal before any request: the sentence, and the id of the box to put the caret in. */
export interface DraftProblem {
  message: string
  field: string
}

/** The review's own required boxes. An empty string would reach the API as `""` and 422 as an
 *  opaque decimal-parse error (TransactionsPanel's Task 14 review M2 lesson). */
export function validateReview(draft: ReviewDraft): DraftProblem | null {
  if (draft.label.trim() === '' || draft.current_base.trim() === '') {
    return {
      message: 'Review name and current base are required',
      field: draft.label.trim() === '' ? 'comp-review-label' : 'comp-review-current-base',
    }
  }
  return validateSplit(draft)
}

function validateSplit(draft: ReviewDraft): DraftProblem | null {
  if (draft.pre_split) {
    const factor = draft.split_factor.trim()
    if (!/^\d+$/.test(factor) || Number(factor) < 1 || Number(factor) > SPLIT_MAX) {
      return { message: `Split factor must be a whole number from 1 to ${SPLIT_MAX}`, field: 'comp-review-split' }
    }
  }
  return null
}

// ── A new review and its grants ─────────────────────────────────────────────────────────

/** One grant row of a new review: what the statement's grant table says, in its own units. */
export interface GrantRowDraft {
  /** React's key for the row — stable while rows above it come and go; never sent. */
  key: number
  label: string
  kind: GrantKind
  /** Statement units, a whole number. */
  rsus: string
  /** The statement's target value of the grant, in dollars. */
  target_value: string
  preset: PresetId
  /** Percent text ("6.25"), read only while the preset is custom. */
  cliff: string
  step: string
  /** Blank = take the server's suggestion (spec §5.3) — the box shows it, marked as such. */
  first_vest: string
  award_id: string
}

export interface CreateDraft {
  review: ReviewDraft
  grants: GrantRowDraft[]
}

/** A spare row: a focal grant on the 4-year quarterly shape, the statements' common case. A
 *  special keeps whatever preset it is given — specials vary — and its row says to check. */
export function grantRow(key: number): GrantRowDraft {
  return {
    key,
    label: '',
    kind: 'refresh',
    rsus: '',
    target_value: '',
    preset: 'quarterly_4y',
    cliff: '',
    step: '',
    first_vest: '',
    award_id: '',
  }
}

export const EMPTY_CREATE: CreateDraft = { review: EMPTY_DRAFT, grants: [grantRow(0)] }

/** The router's own fence (ReviewIn.grants max_length): the form stops offering rows there. */
export const MAX_GRANTS = 10

// What the user TYPES in a row. The kind and the vesting have defaults, so changing either on
// an otherwise empty row is not a grant — and not a draft worth keeping.
const blankRow = (row: GrantRowDraft) =>
  [row.label, row.rsus, row.target_value, row.first_vest, row.award_id].every((text) => text.trim() === '')

/** Nothing typed anywhere: the panel keeps no draft for a form left like this. */
export function isUntouched(draft: CreateDraft): boolean {
  return JSON.stringify(draft.review) === JSON.stringify(EMPTY_DRAFT) && draft.grants.every(blankRow)
}

/** A row's RSUs as the whole number the router's `shares: int` takes, or null. shiftPoint by
 *  zero places is "keep every digit, drop trailing zeros" (AmountInput's count echo), so "406.0"
 *  is 406 while "12.5" is refused — string math, no float ever sees the count. */
function wholeShares(text: string): number | null {
  const canonical = canonicalAmount(text, { expressions: false })
  const whole = isPlainDecimal(canonical) ? shiftPoint(canonical, 0) : canonical
  return /^\d+$/.test(whole) && Number(whole) >= 1 ? Number(whole) : null
}

/** A percent box as the fraction the column stores ("6.25" → "0.0625"), digit for digit; null
 *  for text that is not a plain decimal (percent.ts: the server is no backstop for "1e1"). A
 *  typed percent sign is the box's own unit, not a reason to refuse it: "12.5%" and "12.5 %"
 *  read as 12.5 — refused, the row would silently drop out of the live checks. */
function fraction(text: string): string | null {
  const bare = text.trim().replace(/\s*%$/, '')
  return isPlainDecimal(bare) ? shiftPoint(bare, -2) : null
}

/** Whether a custom Cliff % or Step % box holds a percent the forms take — fraction()'s own test,
 *  so a refused vesting is pointed at the box that was refused, a typed "12.5%" and all. */
export function isPercentBox(text: string): boolean {
  return fraction(text) !== null
}

/** The vesting boxes a grant form holds: the statement form's rows and the grants card alike. */
export type VestingDraft = Pick<GrantRowDraft, 'preset' | 'cliff' | 'step'>

/** A grant's cliff and step: the preset's own strings, or the custom boxes converted; null while
 *  a custom box is not a plain percent. */
export function vestingOf(row: VestingDraft): { cliff_pct: string; step_pct: string } | null {
  if (row.preset !== 'custom') {
    const preset = VESTING_PRESETS[row.preset]
    return { cliff_pct: preset.cliff, step_pct: preset.step }
  }
  const [cliff, step] = [fraction(row.cliff), fraction(row.step)]
  return cliff === null || step === null ? null : { cliff_pct: cliff, step_pct: step }
}

/** The three vesting boxes after the Vesting select moves to `preset` — those three only, so a
 *  caller can spread the result over a newer copy of its row. Custom starts from the shape it
 *  leaves, in the percents its boxes speak ("6.25"); a named preset needs no boxes and ignores
 *  theirs. */
export function withPreset(current: VestingDraft, preset: PresetId): VestingDraft {
  if (preset === 'custom' && current.preset !== 'custom') {
    const from = VESTING_PRESETS[current.preset]
    return { preset, cliff: shiftPoint(from.cliff, 2), step: shiftPoint(from.step, 2) }
  }
  return { preset, cliff: current.cliff, step: current.step }
}

/** A stored grant's cliff and step as the boxes show them: the preset they are by value, or
 *  Custom in their own percents ("0.3125" → "31.25"), digit for digit both ways. */
export function vestingDraftOf(cliff: string, step: string): VestingDraft {
  const preset = presetFor(cliff, step)
  return preset === 'custom'
    ? { preset, cliff: shiftPoint(cliff, 2), step: shiftPoint(step, 2) }
    : { preset, cliff: '', step: '' }
}

/** A row as the router takes it, or null while it is blank or only half typed. */
function grantIn(row: GrantRowDraft): ReviewGrantIn | null {
  const shares = wholeShares(row.rsus)
  const vesting = vestingOf(row)
  if (row.label.trim() === '' || shares === null || vesting === null) return null
  return {
    label: row.label.trim(),
    kind: row.kind,
    shares,
    grant_value: money(row.target_value),
    first_vest_date: date(row.first_vest),
    ...vesting,
    award_id: row.award_id.trim() || null,
  }
}

/**
 * The ONE body both the live checks and the save send (the server's own rule, spec §5: the
 * preview shows exactly what Save will store). Complete rows only — a half-typed row is left out
 * of the checks rather than guessed at, and refused at save (validateCreate). `rows` names the
 * row each sent grant came from, so an answer lands beside the boxes it is about.
 *
 * `focal_year` is absent, not null: the server derives it from the effective date, which a new
 * review is required to have. `refresh_rsus` is the focal RSUs, specials excluded (spec §4.1) —
 * the server does not derive it from the grants, and the drift note compares against it.
 */
export function createRequest(draft: CreateDraft): { body: ReviewIn; rows: number[] } {
  const sent = draft.grants.flatMap((row) => {
    const grant = grantIn(row)
    return grant === null ? [] : [{ key: row.key, grant }]
  })
  const focal = sent.filter(({ grant }) => grant.kind !== 'special')
  return {
    body: {
      ...reviewFields(draft.review),
      refresh_rsus: focal.length === 0 ? null : String(focal.reduce((sum, { grant }) => sum + grant.shares, 0)),
      grants: sent.map(({ grant }) => grant),
    },
    rows: sent.map(({ key }) => key),
  }
}

// The boxes a new review cannot be checked or saved without, by id, in the form's order.
const REQUIRED: { field: string; name: string; filled: (review: ReviewDraft) => boolean }[] = [
  { field: 'comp-review-label', name: 'review name', filled: (r) => r.label.trim() !== '' },
  { field: 'comp-review-current-base', name: 'current base', filled: (r) => r.current_base.trim() !== '' },
  { field: 'comp-review-effective', name: 'effective date', filled: (r) => r.base_effective_date !== '' },
]
const EQUITY_TERMS: typeof REQUIRED = [
  { field: 'comp-review-grant-date', name: 'grant date', filled: (r) => r.grant_date !== '' },
  { field: 'comp-review-price', name: 'conversion price', filled: (r) => r.grant_price.trim() !== '' },
]

/**
 * What the live checks still wait for, in the form's order — empty once they can run. The name
 * is on the list although the server would default it: a defaulted "2030 focal" can collide
 * with a migrated review of that name, and a conflict the user never typed is noise. The equity
 * terms join once a grant is filled in, the server's own 422 asked here in words instead.
 */
export function checksWaitFor(draft: CreateDraft): string[] {
  const needed = createRequest(draft).rows.length > 0 ? [...REQUIRED, ...EQUITY_TERMS] : REQUIRED
  return needed.filter((box) => !box.filled(draft.review)).map((box) => box.name)
}

/**
 * What a save refuses before a request is spent, in the statement's reading order: the review's
 * required boxes, the split factor, the equity terms a review with grants needs (the server's
 * sentence, one wording for one rule), then each typed grant row by its number.
 */
export function validateCreate(draft: CreateDraft): DraftProblem | null {
  const missing = REQUIRED.find((box) => !box.filled(draft.review))
  if (missing !== undefined) {
    return { message: 'Review name, current base and effective date are required', field: missing.field }
  }
  const split = validateSplit(draft.review)
  if (split !== null) return split
  const typed = draft.grants.map((row, index) => ({ row, index })).filter(({ row }) => !blankRow(row))
  const terms = EQUITY_TERMS.find((box) => !box.filled(draft.review))
  if (typed.length > 0 && terms !== undefined) {
    return { message: 'A review with grants needs its conversion price and grant date', field: terms.field }
  }
  for (const { row, index } of typed) {
    const n = index + 1
    if (row.label.trim() === '') return { message: `Grant ${n} needs a name`, field: `comp-review-grant-label-${index}` }
    if (wholeShares(row.rsus) === null) {
      return { message: `Grant ${n}'s RSUs must be a whole number of at least 1`, field: `comp-review-grant-rsus-${index}` }
    }
    if (row.preset === 'custom' && vestingOf(row) === null) {
      return {
        message: `Grant ${n}'s cliff and step must be plain percents, like 6.25`,
        field: isPercentBox(row.cliff) ? `comp-review-grant-step-${index}` : `comp-review-grant-cliff-${index}`,
      }
    }
  }
  return null
}
