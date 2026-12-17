import type { BankTransaction, RuleOffer, TransactionState } from '../../api/bankTransactions'
import type { PlacementTarget } from '../../api/spendingFeed'
import type { CategoryOut, PersonOut } from '../../types/api'
import { formatCurrency } from '../../utils/format'
import { LONG_MONTHS } from '../../utils/asOf'
import { dayName, monthName } from '../../utils/timeWords'

// Every sentence of the transactions list (2026-12-17 spending-from-transactions spec §11.4, §12) as a
// function, so the tests pin the words and the guide can quote them; and the "Where it goes" select's
// entries with the encoding of their values.

/** Where a transaction goes, as the server takes it: a null target needs the reader. */
export interface Where {
  target: PlacementTarget | null
  category_id: number | null
  person_id: number | null
}

export interface WhereOption {
  value: string
  label: string
  /** The prompt an unplaced transaction's select shows: never chosen. */
  disabled?: boolean
}

/** The select's value for "Back to automatic": the reader's choice cleared. */
export const AUTOMATIC = 'automatic'

/** The merchant when there is one, else the description: the row's main text. */
export function transactionName(txn: Pick<BankTransaction, 'merchant' | 'description'>): string {
  const merchant = txn.merchant?.trim() ?? ''
  return merchant !== '' ? merchant : txn.description
}

/** Plaid's category without its primary half: "Food and drink · Groceries" → "Groceries". */
function plaidShort(label: string): string {
  const parts = label.split(' · ')
  return parts[parts.length - 1]
}

/** The quiet line under the select: who placed it. Only a transaction that needs the reader is in the
 *  attention tone, and it says so in words. */
export function howWords(txn: BankTransaction): { text: string; attention: boolean } {
  switch (txn.placement.how) {
    case 'you':
      return { text: 'You chose this', attention: false }
    case 'rule':
      // The rule's own words when the server sends them: a text rule can place a transaction that
      // would itself offer a merchant rule, and naming that merchant would name the wrong rule.
      return {
        text: `Your rule for ${txn.placement.rule_label ?? txn.rule_offer?.label ?? transactionName(txn)}`,
        attention: false,
      }
    case 'list':
    case 'suggested': {
      const suffix = txn.placement.how === 'suggested' ? ' (suggested match)' : ''
      return {
        text: txn.plaid_category === null ? `Placed by Plaid’s category${suffix}` : `Plaid calls it ${plaidShort(txn.plaid_category)}${suffix}`,
        attention: false,
      }
    }
    case 'account':
      return { text: 'Its account is not counted', attention: false }
    case 'currency':
      return { text: 'Not in US dollars', attention: false }
    case 'none':
      return { text: 'Needs a category', attention: true }
  }
}

/** The quiet line under the merchant: the account, then Plaid's category; "Added by hand" for one the
 *  reader added. */
export function accountWords(txn: Pick<BankTransaction, 'account' | 'plaid_category'>): string {
  if (txn.account === null) return 'Added by hand'
  const { institution_name, name, mask } = txn.account
  const parts = [institution_name, `${name}${mask ? ` ··${mask}` : ''}`]
  if (txn.plaid_category !== null) parts.push(txn.plaid_category)
  return parts.join(' · ')
}

/** Money spent plain; money in (negative in Plaid's sign) with a leading "+", and `incoming` for the
 *  word "in" a screen reader hears. Another currency is never given a dollar sign. */
export function amountWords(txn: Pick<BankTransaction, 'amount' | 'currency'>): {
  sign: '' | '+'
  figure: string
  incoming: boolean
} {
  const value = Number(txn.amount)
  const incoming = value < 0
  const size = Math.abs(value)
  const figure =
    txn.currency === null || txn.currency === 'USD'
      ? formatCurrency(size)
      : `${size.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${txn.currency}`
  return { sign: incoming ? '+' : '', figure, incoming }
}

/** The select's accessible name says which transaction it places: "Where it goes: Example Market, Nov 28,
 *  $54.10". */
export function selectName(txn: BankTransaction): string {
  const amount = amountWords(txn)
  return `Where it goes: ${transactionName(txn)}, ${dayName(txn.spent_on)}, ${amount.figure}${amount.incoming ? ' in' : ''}`
}

/** Take-home is offered per person only in a household of two or more (spec §11.4). */
export function perPerson(people: readonly PersonOut[]): boolean {
  return people.length >= 2
}

function ordered(categories: readonly CategoryOut[]): CategoryOut[] {
  return [...categories].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
}

/** What the select offers: the active categories in order, Take-home pay (one per person in a household
 *  of two or more), Not counted. */
export function whereOptions(categories: readonly CategoryOut[], people: readonly PersonOut[]): WhereOption[] {
  const options: WhereOption[] = ordered(categories)
    .filter((category) => category.is_active)
    .map((category) => ({ value: `category:${category.id}`, label: category.name }))
  if (perPerson(people)) {
    for (const person of people) options.push({ value: `take_home:${person.id}`, label: `Take-home pay · ${person.name}` })
  } else {
    options.push({ value: 'take_home', label: 'Take-home pay' })
  }
  options.push({ value: 'not_counted', label: 'Not counted' })
  return options
}

/** A placement as the select's value. A household of fewer than two has one take-home entry, whoever
 *  the placement names; a placement that needs the reader is the prompt's empty value. */
export function encodeWhere(where: Where, byPerson: boolean): string {
  switch (where.target) {
    case 'category':
      return `category:${where.category_id}`
    case 'take_home':
      return byPerson && where.person_id !== null ? `take_home:${where.person_id}` : 'take_home'
    case 'not_counted':
      return 'not_counted'
    case null:
      return ''
  }
}

/** The select's value as the body the server takes; "Back to automatic" is a null target. */
export function decodeWhere(value: string): Where {
  const [kind, id] = value.split(':')
  if (kind === 'category') return { target: 'category', category_id: Number(id), person_id: null }
  if (kind === 'take_home') return { target: 'take_home', category_id: null, person_id: id === undefined ? null : Number(id) }
  if (kind === 'not_counted') return { target: 'not_counted', category_id: null, person_id: null }
  return { target: null, category_id: null, person_id: null }
}

/** One row's whole select: the prompt while it needs the reader, what `whereOptions` offers, the current
 *  value when the list no longer offers it (a retired or removed category, take-home with no person in a
 *  household of two), and "Back to automatic" once the reader has decided a feed transaction. */
export function selectOptions(
  txn: BankTransaction,
  categories: readonly CategoryOut[],
  people: readonly PersonOut[],
): WhereOption[] {
  const offered = whereOptions(categories, people)
  const current = encodeWhere(txn.placement, perPerson(people))
  const options: WhereOption[] = []
  if (current === '') options.push({ value: '', label: 'Choose where it goes', disabled: true })
  options.push(...offered)
  if (current !== '' && !offered.some((option) => option.value === current)) {
    const extra = (() => {
      if (txn.placement.target === 'category') {
        const category = categories.find((c) => c.id === txn.placement.category_id)
        return category === undefined ? 'A removed category' : `${category.name} (retired)`
      }
      return 'Take-home pay · no person yet'
    })()
    // Beside its kind: a category among the categories, take-home before Not counted.
    const at = txn.placement.target === 'category' ? offered.findIndex((o) => !o.value.startsWith('category:')) : offered.length - 1
    options.splice(options.length - offered.length + at, 0, { value: current, label: extra })
  }
  if (txn.decided && txn.source === 'feed') options.push({ value: AUTOMATIC, label: 'Back to automatic' })
  return options
}

function categoryName(id: number | null, categories: readonly CategoryOut[]): string {
  return categories.find((category) => category.id === id)?.name ?? 'a removed category'
}

/** The line offered under a row just placed (spec §11.4). */
export function offerQuestion(
  offer: RuleOffer,
  where: Where,
  categories: readonly CategoryOut[],
  people: readonly PersonOut[],
): string {
  if (where.target === 'category') return `Always put ${offer.label} in ${categoryName(where.category_id, categories)}?`
  if (where.target === 'take_home') {
    const person = people.find((p) => p.id === where.person_id)
    return person === undefined
      ? `Always count ${offer.label} as take-home pay?`
      : `Always count ${offer.label} as take-home pay for ${person.name}?`
  }
  return `Never count ${offer.label}?`
}

/** What **Always** did: how many other transactions the new rule moved. */
export function movedWords(label: string, count: number): string {
  if (count === 0) return 'Saved the rule.'
  return `Moved ${count} other ${label} ${count === 1 ? 'transaction' : 'transactions'}.`
}

/** "November transactions" ("November 2025 transactions" outside the server's year). */
export function dialogTitle(month: string): string {
  return `${monthName(month)} transactions`
}

const STATES: { value: TransactionState; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'unplaced', label: 'To place' },
  { value: 'counted', label: 'Counted' },
  { value: 'not_counted', label: 'Not counted' },
]

/** The segmented filter's entries with the server's counts ("All 143", "To place 4"); no counts before
 *  the first answer. The count's leading space parts it from the label in the button's accessible name
 *  ("To place 4", not "To place4"); the pill, a flex item, drops it on screen. */
export function filterOptions(
  counts: Record<TransactionState, number> | null,
): { value: TransactionState; label: string; badge?: string }[] {
  return STATES.map((state) =>
    counts === null ? { ...state } : { ...state, badge: ` ${counts[state.value].toLocaleString('en-US')}` },
  )
}

/** An empty list: the month by name, or plainly when a filter or a search emptied it. */
export function emptyWords(month: string, filtered: boolean): string {
  return filtered ? 'Nothing here.' : `No transactions in ${monthName(month)}.`
}

/** The line under the Spending page's table: placements move no stored figure (spec §12). */
export function updateLinkWords(month: string): { line: string; link: string; href: string } {
  const name = monthName(month)
  return {
    line: `Placing transactions saves no amount. ${name}’s spending is entered and saved in the Monthly update.`,
    link: `Open ${name}’s monthly update →`,
    href: `/update?month=${month}&step=spending`,
  }
}

/** The stepper's month: "November 2026", always with its year, since the stepper crosses years. */
export function monthHeading(month: string): string {
  return `${LONG_MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`
}

/** The Transactions view with nothing stored at all (spec §12). */
export const NO_TRANSACTIONS = {
  line: 'No linked account shares its transactions yet.',
  link: 'Open Connections',
  href: '/connections',
} as const
