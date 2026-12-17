import type {
  SpendingProposal,
  SpendingProposalLine,
  SpendingProposalSummary,
} from '../../api/spendingProposal'
import { canonicalAmount, isAmount } from '../../utils/amount'
import { dayOf, monthNameOf } from './monthlyCopy'
import { flowsKey } from './parts'
import { sameCents } from './sources'

// Where each spending figure came from (2026-12-17 spending from transactions spec §11): the pure
// half of the Spending step's seed, its marks, the lines above its table and "Use the transactions".
// The page keeps the state; this module only answers questions about a proposal and the boxes on
// screen, as sources.ts does for the Balances step.

/** The Spending step's boxes, as the page holds them. */
export interface FlowsBoxes {
  amounts: Record<number, string>
  netPay: string
  netPayByPerson?: Record<number, string>
}

/** The proposal worth showing, or null: an inactive one, or anything that is not the §9.5 shape
 *  (an older backend, a proxy's error page), changes nothing on the page (§3.12). */
export function usableSpendingProposal(answer: unknown): SpendingProposal | null {
  if (typeof answer !== 'object' || answer === null) return null
  const candidate = answer as Partial<SpendingProposal>
  if (candidate.active !== true || !Array.isArray(candidate.lines) || !Array.isArray(candidate.waiting)) return null
  if (typeof candidate.summary !== 'object' || candidate.summary === null) return null
  const pay = candidate.take_home
  if (typeof pay !== 'object' || pay === null || !Array.isArray(pay.by_person)) return null
  return candidate as SpendingProposal
}

/** §11.1's three cases: a month with nothing stored (the proposal seeds it), one the job recorded
 *  and nobody has saved since (the stored figures are the base, the boxes show the proposal's), and
 *  any other (the reader's own figures, shown as stored). */
export type SpendingCase = 'empty' | 'recorded' | 'typed'

export function spendingCase(proposal: SpendingProposal, spendingStored: boolean): SpendingCase {
  if (!spendingStored) return 'empty'
  return proposal.recorded_automatically ? 'recorded' : 'typed'
}

const negative = (value: string) => isAmount(value) && Number(canonicalAmount(value)) < 0

/** The take-home the proposal fills (§11.1, the recorder's rule in §8): the household figure for a
 *  household of fewer than two, each person's when every pay deposit has one; else nothing. Never a
 *  negative figure, which the books refuse. A person no deposit names stays blank, as the job
 *  leaves them out: the transactions do not know that pay. */
export function takeHomeSeed(
  proposal: SpendingProposal,
  personIds: readonly number[],
): Pick<FlowsBoxes, 'netPay' | 'netPayByPerson'> | null {
  const pay = proposal.take_home
  if (pay.count === 0 || negative(pay.value)) return null
  if (personIds.length < 2) return { netPay: pay.value, netPayByPerson: undefined }
  if (pay.unassigned_count > 0 || pay.by_person.length === 0) return null
  if (pay.by_person.some((entry) => negative(entry.value))) return null
  const byPerson = new Map(pay.by_person.map((entry) => [entry.person_id, entry.value]))
  return {
    netPay: pay.value,
    netPayByPerson: Object.fromEntries(personIds.map((id) => [id, byPerson.get(id) ?? ''])),
  }
}

/** What the boxes show in the first two cases of §11.1: each line's value, 0.00 for every other
 *  category on screen (a category the job wrote that has no line any more included), and the
 *  take-home by the rule above — else the take-home `stored` holds. */
export function proposalBoxes(
  proposal: SpendingProposal,
  categoryIds: readonly number[],
  personIds: readonly number[],
  stored: FlowsBoxes,
): FlowsBoxes {
  const lines = new Map(proposal.lines.map((entry) => [entry.category_id, entry.value]))
  const pay = takeHomeSeed(proposal, personIds) ?? { netPay: stored.netPay, netPayByPerson: stored.netPayByPerson }
  return {
    amounts: Object.fromEntries(categoryIds.map((id) => [id, lines.get(id) ?? '0.00'])),
    netPay: pay.netPay,
    netPayByPerson: pay.netPayByPerson,
  }
}

/** Does a seed put in a box anything a save would write — an amount that is not zero, or a take-home?
 *  Only then is the Spending step's Save on for an untouched month (§11.1, the phase 1 rule). */
export function seedFills(boxes: FlowsBoxes): boolean {
  return (
    Object.values(boxes.amounts).some((value) => isAmount(value) && Number(canonicalAmount(value)) !== 0) ||
    boxes.netPay.trim() !== ''
  )
}

/** A newer proposal's boxes, laid only over the boxes still holding what was last put there (§11.1):
 *  a box the reader typed in keeps the reader's figure. The take-home moves as one. */
export function followProposal(current: FlowsBoxes, shown: FlowsBoxes, target: FlowsBoxes): FlowsBoxes {
  const amounts = Object.fromEntries(
    Object.entries(current.amounts).map(([id, value]) => {
      const key = Number(id)
      return [key, key in shown.amounts && value === shown.amounts[key] && key in target.amounts ? target.amounts[key] : value]
    }),
  )
  const payUntouched =
    current.netPay === shown.netPay &&
    JSON.stringify(current.netPayByPerson ?? null) === JSON.stringify(shown.netPayByPerson ?? null)
  return payUntouched
    ? { amounts, netPay: target.netPay, netPayByPerson: target.netPayByPerson }
    : { amounts, netPay: current.netPay, netPayByPerson: current.netPayByPerson }
}

/** What an answer moves on the page (§11.1). */
export interface Landing {
  /** The boxes as they now stand; null leaves them as they are. */
  boxes: FlowsBoxes | null
  /** New starting values, for a month with nothing stored; null leaves them. */
  base: FlowsBoxes | null
  /** What the boxes that follow the proposal now hold; null when none does (a restored draft stands). */
  shown: FlowsBoxes | null
  /** The seed put in a box something a save would write: the Save is on for an untouched month. */
  prefilled: boolean
}

export function landProposal(input: {
  proposal: SpendingProposal
  /** The month holds a spending row or a take-home. */
  spendingStored: boolean
  /** The step's starting values: what is stored, or the seed. */
  stored: FlowsBoxes
  current: FlowsBoxes
  shown: FlowsBoxes | null
  categoryIds: readonly number[]
  personIds: readonly number[]
}): Landing {
  const kase = spendingCase(input.proposal, input.spendingStored)
  // The reader's own figures: nothing is filled; the marks and Use the transactions do the talking.
  if (kase === 'typed') return { boxes: null, base: null, shown: input.shown, prefilled: false }
  const target = proposalBoxes(input.proposal, input.categoryIds, input.personIds, input.stored)
  // A month with nothing stored starts on the proposal, so an untouched seed files no draft and a
  // restored draft's discard lands on it; a recorded month keeps what the job stored as its base, so
  // a placement made since shows as a change.
  const base = kase === 'empty' ? target : null
  const prefilled = kase === 'empty' && seedFills(target)
  if (input.shown === null) return { boxes: null, base, shown: null, prefilled }
  return { boxes: followProposal(input.current, input.shown, target), base, shown: target, prefilled }
}

/** Two sets of boxes say the same thing, by the rule that decides whether the step is dirty. */
export function boxesMatch(a: FlowsBoxes, b: FlowsBoxes): boolean {
  return flowsKey(a) === flowsKey(b)
}

/** A quiet mark: its words on screen, and the button's whole name for a screen reader. */
export interface CountMark {
  text: string
  label: string
}

const transactionsWord = (n: number) => `${n} transaction${n === 1 ? '' : 's'}`
const depositsWord = (n: number) => `${n} pay deposit${n === 1 ? '' : 's'}`

/** The mark beside a category's name (§11.2), while its box holds the line's value to the cent. */
export function categoryMark(
  entry: SpendingProposalLine | undefined,
  box: string,
  month: string,
  categoryName: string,
): CountMark | null {
  if (entry === undefined || !sameCents(box, entry.value)) return null
  const text = transactionsWord(entry.count)
  return { text, label: `${monthNameOf(month)} ${categoryName}: ${text}, show them` }
}

/** The mark under the take-home boxes (§11.2), while they hold the figures the proposal fills. */
export function takeHomeMark(
  proposal: SpendingProposal,
  boxes: Pick<FlowsBoxes, 'netPay' | 'netPayByPerson'>,
  personIds: readonly number[],
  month: string,
): CountMark | null {
  const seed = takeHomeSeed(proposal, personIds)
  if (seed === null) return null
  if (seed.netPayByPerson === undefined) {
    if (!sameCents(boxes.netPay, seed.netPay)) return null
  } else {
    const typed = boxes.netPayByPerson
    if (typed === undefined) return null
    const same = personIds.every((id) => {
      const want = seed.netPayByPerson?.[id] ?? ''
      const have = typed[id] ?? ''
      return want === '' ? have.trim() === '' : sameCents(have, want)
    })
    if (!same) return null
  }
  const deposits = depositsWord(proposal.take_home.count)
  return { text: `From ${deposits}`, label: `${monthNameOf(month)} take-home: ${deposits}, show them` }
}

/** "From 143 transactions on 6 accounts." (§11.3); null when the month has none to describe. */
export function feedSentence(summary: SpendingProposalSummary): string | null {
  if (summary.transactions === 0) return null
  const on = summary.accounts === 0 ? '' : ` on ${summary.accounts} account${summary.accounts === 1 ? '' : 's'}`
  return `From ${transactionsWord(summary.transactions)}${on}.`
}

export function unplacedSentence(count: number): string {
  return count === 1 ? '1 transaction still needs a category.' : `${count} transactions still need a category.`
}

export function unassignedSentence(count: number): string {
  return count === 1 ? '1 pay deposit has no person yet.' : `${count} pay deposits have no person yet.`
}

/** The job's note on a month it recorded (§11.3), in place of the "saved during {Month}" banner,
 *  which would be untrue of it. The reader still saves or confirms: the machine never certifies. */
export function recordedSpendingSentence(day: string): string {
  return `Recorded automatically on ${dayOf(day)} from your transactions. Add anything they miss and save, or confirm it's complete.`
}

export function categoriesDifferSentence(count: number): string {
  return count === 1
    ? '1 category differs from your transactions.'
    : `${count} categories differ from your transactions.`
}

/** What **Use the transactions** fills (§11.3) on a month with the reader's own figures: each
 *  category on screen whose stored amount is not its line's value — a line with no stored row counts
 *  as stored 0.00 — and whose box does not hold that value already. */
export function transactionsToUse(
  proposal: SpendingProposal,
  boxes: Record<number, string>,
  categoryIds: readonly number[],
): Record<number, string> {
  const onScreen = new Set(categoryIds)
  return Object.fromEntries(
    proposal.lines
      .filter((entry) => onScreen.has(entry.category_id))
      .filter((entry) => !sameCents(entry.stored ?? '0.00', entry.value))
      .filter((entry) => !sameCents(boxes[entry.category_id] ?? '', entry.value))
      .map((entry) => [entry.category_id, entry.value]),
  )
}
