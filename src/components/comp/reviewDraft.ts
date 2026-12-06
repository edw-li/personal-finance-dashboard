// The comp review form's draft and its conversions to the wire (2026-12-06 comp review statements
// spec §8.2). Every box is held as the raw text the user typed — the house Record<field, string>
// posture — and turned into a request body only here, so the rules that matter (which column is
// money, which keeps four decimals, what a blank box means) are pure and tested on their own and
// the form component only renders.
import type { CompEventCreate, CompEventOut, CompEventUpdate, ReviewCycle } from '../../types/api'
import { canonicalAmount } from '../../utils/amount'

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
 * The focal year has no box: it is the calendar year the review took effect, which is exactly
 * what the server derives on create, so an edit that moves the date across a new year moves it
 * too. Without a date the stored year stands.
 */
export function reviewUpdateBody(draft: ReviewDraft, stored: CompEventOut): CompEventUpdate {
  const effective = draft.base_effective_date
  return {
    ...reviewFields(draft),
    focal_year: effective === '' ? stored.focal_year : Number(effective.slice(0, 4)),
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
  if (draft.pre_split) {
    const factor = draft.split_factor.trim()
    if (!/^\d+$/.test(factor) || Number(factor) < 1 || Number(factor) > SPLIT_MAX) {
      return { message: `Split factor must be a whole number from 1 to ${SPLIT_MAX}`, field: 'comp-review-split' }
    }
  }
  return null
}
