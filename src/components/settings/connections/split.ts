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
const SHARE_KINDS: { value: SplitKind; label: string }[] = [
  { value: 'espp', label: 'ESPP shares' },
  { value: 'rest', label: 'Everything else' },
]

export function splitKindLabel(kind: SplitKind): string {
  return [...SPLIT_KINDS, ...SHARE_KINDS].find((entry) => entry.value === kind)?.label ?? kind
}

/** A split by ESPP shares: exactly two members, one `espp` and one `rest`. */
export function isShareSplit(members: readonly SplitMember[]): boolean {
  return (
    members.length === 2 &&
    members.some((member) => member.kind === 'espp') &&
    members.some((member) => member.kind === 'rest')
  )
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
