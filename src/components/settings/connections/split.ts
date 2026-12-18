import type { SplitKind, SplitMember } from '../../../api/connections'

// The split dialog's vocabulary and its refusals (2026-12-17 account connections spec §10.3, §11.2).

/** What goes into each member, in the reader's words (§11.2). */
export const SPLIT_KINDS: { value: SplitKind; label: string }[] = [
  { value: 'pre_tax', label: 'Traditional contributions' },
  { value: 'roth', label: 'Roth contributions' },
  { value: 'after_tax', label: 'After-tax contributions' },
  { value: 'employer_match', label: 'Employer match' },
  { value: 'none', label: 'No new money' },
]

// The two halves of a split by ESPP shares: named in the members summary, never offered in the
// contribution split's list (saving them back from there would turn an exact reading into an estimate).
// The holding's half of a split by a holding is named by its symbol where the symbol is known (the
// members summary does that); this is the word when it is not.
const SHARE_KINDS: { value: SplitKind; label: string }[] = [
  { value: 'espp', label: 'ESPP shares' },
  { value: 'holding', label: 'The holding' },
  { value: 'rest', label: 'Everything else' },
]

export function splitKindLabel(kind: SplitKind): string {
  return [...SPLIT_KINDS, ...SHARE_KINDS].find((entry) => entry.value === kind)?.label ?? kind
}

/** Exactly two members, one of `kind` and one `rest`. */
function isPairWithRest(members: readonly SplitMember[], kind: SplitKind): boolean {
  return (
    members.length === 2 &&
    members.some((member) => member.kind === kind) &&
    members.some((member) => member.kind === 'rest')
  )
}

/** A split by ESPP shares: exactly two members, one `espp` and one `rest`. */
export function isShareSplit(members: readonly SplitMember[]): boolean {
  return isPairWithRest(members, 'espp')
}

/** A split by a holding: exactly two members, one `holding` and one `rest`. */
export function isHoldingSplit(members: readonly SplitMember[]): boolean {
  return isPairWithRest(members, 'holding')
}

export interface SplitRow {
  /** A stable key for React: rows are added and removed in the middle. */
  key: number
  account: string
  kind: SplitKind | ''
  /** A stored member whose account can no longer be chosen: its name, until the row is chosen again. */
  stale?: string
}

/** The refusals the server would make, made before anything is sent. */
export function splitRefusal(rows: readonly SplitRow[]): string | null {
  if (rows.length < 2) return 'A split needs at least two accounts.'
  if (rows.some((row) => row.account === '')) return 'Choose an account on every row.'
  if (rows.some((row) => row.kind === '')) return 'Choose what goes in on every row.'
  const ids = rows.map((row) => row.account)
  if (new Set(ids).size !== ids.length) return 'Each account can be named once.'
  return null
}

/** The share split's refusals, made before anything is sent: `espp` and `rest` are account ids or ''. */
export function sharesRefusal(espp: string, rest: string): string | null {
  if (espp === '') return 'Choose an account for the ESPP shares.'
  if (rest === '') return 'Choose an account for everything else.'
  if (espp === rest) return 'The two accounts must be different.'
  return null
}

/** The holding split's refusals, made before anything is sent: `symbol` is the chosen symbol or '',
 *  `holding` and `rest` are account ids or ''. */
export function holdingRefusal(symbol: string, holding: string, rest: string): string | null {
  if (symbol === '') return 'Choose the holding to split by.'
  if (holding === '') return `Choose an account for ${symbol}.`
  if (rest === '') return 'Choose an account for everything else.'
  if (holding === rest) return 'The two accounts must be different.'
  return null
}
