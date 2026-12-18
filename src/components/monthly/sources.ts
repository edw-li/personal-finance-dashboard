import type { MonthProposal, ProposalRow, ProposalSource, ProposalSummary } from '../../api/monthProposal'
import { canonicalAmount, isAmount, quantize } from '../../utils/amount'
import { addMonths } from '../../utils/months'
import { dayOf, monthNameOf } from './monthlyCopy'

// Where each balance came from (account connections spec §12): the pure half of the Balances step's
// prefill, source marks, summary line and "Use the readings". The page keeps the state; this module
// only answers questions about a proposal and the boxes on screen.

/** The sources whose value seeds a month with no snapshot and earns a mark (spec §12.1, §12.2).
 *  A carried row is today's seed already, and a `none` row has no value. */
const MARKED: ReadonlySet<ProposalSource> = new Set(['synced', 'estimated', 'rule'])

/** The proposal worth showing, or null: an inactive one, or anything that is not the §10.4 shape
 *  (an older backend, a proxy's error page), changes nothing on the page. */
export function usableProposal(answer: unknown): MonthProposal | null {
  if (typeof answer !== 'object' || answer === null) return null
  const candidate = answer as Partial<MonthProposal>
  if (candidate.active !== true || !Array.isArray(candidate.rows)) return null
  if (typeof candidate.summary !== 'object' || candidate.summary === null) return null
  return candidate as MonthProposal
}

/** An amount as whole cents, rounded the way the server stores it; null for a blank or for text
 *  that is not an amount. Decimal strings throughout: a float would miss a half-cent tie. */
function cents(raw: string): number | null {
  if (!isAmount(raw)) return null
  const fixed = quantize(canonicalAmount(raw), 2)
  if (!/^[+-]?\d+\.\d{2}$/.test(fixed)) return null
  return Number(fixed.replace('.', '')) || 0
}

/** Do a box and a proposal value name the same figure, to the cent? */
export function sameCents(box: string, value: string | null): boolean {
  if (value === null) return false
  const a = cents(box)
  return a !== null && a === cents(value)
}

const marked = (row: ProposalRow): row is ProposalRow & { value: string } =>
  MARKED.has(row.source) && row.value !== null && isAmount(row.value)

/** The sources that are something read from an institution. A rule is not: it seeds a month that
 *  has no figure yet, and never argues with one the reader stored. */
const READ: ReadonlySet<ProposalSource> = new Set(['synced', 'estimated'])

/** The values that seed a month with no snapshot (spec §12.1), for the given rows only: the page
 *  hands it the rows that take a box, so a derived parent is never seeded here. */
export function prefillFrom(proposal: MonthProposal, ids: Iterable<number>): Record<number, string> {
  const wanted = new Set(ids)
  return Object.fromEntries(
    proposal.rows.filter((row) => wanted.has(row.account_id) && marked(row)).map((row) => [row.account_id, row.value as string]),
  )
}

/** The fills a late proposal may make: only boxes that still hold their seed, so nothing the reader
 *  typed while it was on its way is overwritten. */
export function untouchedFills(
  current: Record<number, string>,
  seed: Record<number, string>,
  fills: Record<number, string>,
): Record<number, string> {
  return Object.fromEntries(Object.entries(fills).filter(([id]) => current[Number(id)] === seed[Number(id)]))
}

export type SourceMark =
  | { kind: 'mark'; text: string; description: string; note?: string }
  | { kind: 'note'; text: string }

/** The quiet mark beside an account's name (spec §12.2), shown only while the box holds the
 *  proposal's value; else the row's note, if it has one. A read row's note is about the very
 *  figure in the box (lots the account cannot cover, spec §8.5), so it is said beside the mark
 *  instead of waiting for the figure to be changed. */
export function sourceMark(row: ProposalRow | undefined, box: string): SourceMark | null {
  if (row === undefined) return null
  if (marked(row) && sameCents(box, row.value)) {
    const day = row.reading_date === null ? null : dayOf(row.reading_date)
    if (row.source === 'synced') {
      const from = row.label === null ? '' : ` from ${row.label}`
      return {
        kind: 'mark',
        text: day === null ? 'Read' : `Read ${day}`,
        description: `Read${from}${day === null ? '' : ` on ${day}`}`,
        ...(row.note === null || row.note === '' ? {} : { note: row.note }),
      }
    }
    if (row.source === 'estimated') {
      // The label is the institution; what was read from it is the plan's one total.
      const from = row.label === null ? '' : ` from the ${row.label} total`
      return {
        kind: 'mark',
        text: 'Estimated',
        description: `Estimated${from}${day === null ? '' : ` read ${day}`}`,
      }
    }
    return { kind: 'mark', text: 'By rule', description: row.label ?? 'By rule' }
  }
  return row.note === null || row.note === '' ? null : { kind: 'note', text: row.note }
}

/** The step's one summary line (spec §12.3), or null when no source holds a row. */
export function summarySentence(summary: ProposalSummary, month: string): string | null {
  const parts = [
    summary.synced > 0 ? `${summary.synced} read from your accounts` : null,
    summary.estimated > 0 ? `${summary.estimated} estimated` : null,
    summary.rule > 0 ? `${summary.rule} by rule` : null,
    summary.carried > 0 ? `${summary.carried} carried from ${dayOf(addMonths(month, -1))}` : null,
  ].filter((part): part is string => part !== null)
  return parts.length === 0 ? null : `${parts.join(', ')}.`
}

/** What **Use the readings** fills (spec §12.3): the editable rows whose stored figure differs from
 *  a reading or an estimate made from one, and whose box does not hold that value already. */
export function readingsToUse(
  proposal: MonthProposal,
  boxes: Record<number, string>,
  editable: ReadonlySet<number>,
): Record<number, string> {
  return Object.fromEntries(
    proposal.rows
      .filter((row) => editable.has(row.account_id) && READ.has(row.source) && marked(row) && row.stored !== null)
      .filter((row) => !sameCents(row.stored as string, row.value) && !sameCents(boxes[row.account_id] ?? '', row.value))
      .map((row) => [row.account_id, row.value as string]),
  )
}

export function differsSentence(count: number): string {
  return count === 1
    ? '1 account has a newer reading than what is entered.'
    : `${count} accounts have a newer reading than what is entered.`
}

/** The job's note on a month it recorded (spec §12.3). It names the action that marks the month
 *  reviewed — the Review step's close — so it stays true after the reader edits a figure: the
 *  machine never certifies (spec §3.1). */
export function recordedSentence(day: string, month: string): string {
  return `Recorded automatically on ${dayOf(day)}. It counts as reviewed only once you choose Save and close ${monthNameOf(month)} on the Review step.`
}
