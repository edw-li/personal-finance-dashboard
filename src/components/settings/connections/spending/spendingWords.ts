import type {
  CategoryMapRow,
  PlacementTarget,
  SpendingFeed,
  SpendingFeedAccount,
  SpendingFeedOverview,
  SpendingRule,
} from '../../../../api/spendingFeed'
import type { CategoryOut, PersonOut } from '../../../../types/api'
import { formatCurrency, formatDate } from '../../../../utils/format'

// The Spending card's sentences (spending-from-transactions spec §10.1–§10.5), pure so each one is
// pinned alone and the guide can quote them. Nothing here works out money the books keep: every
// figure is the server's, only worded, and the one sum (a comparison's difference) is in whole cents.

/** "2,140": a count in the house number format. */
function count(n: number): string {
  return n.toLocaleString('en-US')
}

/** The card's state before any bank or card login can give transactions: what it would do. */
export const INACTIVE_SENTENCE =
  'Once a bank or card login is linked, the dashboard reads its transactions each day, puts each one in your categories, and on the 5th fills in last month’s spending for you to confirm.'

/** The earliest day among `days` (ISO, so they sort as text), or null. */
function earliest(days: readonly (string | null)[]): string | null {
  const known = days.filter((day): day is string => day !== null).sort()
  return known[0] ?? null
}

/** The card's first sentence (§10.1): which accounts count, how many transactions are read, and the
 *  earliest day a counting account reaches back to. An account under a login that does not share
 *  transactions (its feed `none`) gives none whatever its switch says, so it is not counted here; a
 *  login not read yet, or still arriving, will give some, so its accounts are. */
export function headSentence(card: SpendingFeedOverview): string {
  const silent = new Set(card.feeds.filter((feed) => feed.status === 'none').map((feed) => feed.connection_id))
  const switchedOn = card.accounts.filter((account) => account.counts)
  if (switchedOn.length === 0) return 'No linked account counts as spending yet.'
  const counting = switchedOn.filter((account) => !silent.has(account.connection_id))
  if (counting.length === 0) return 'No account that counts as spending is under a login that shares its transactions.'
  const accounts = `Transactions from ${counting.length} account${counting.length === 1 ? '' : 's'} count as spending`
  const total = card.counts.transactions
  if (total === 0) return `${accounts}; none read yet.`
  const from = earliest(counting.filter((account) => account.transactions > 0).map((account) => account.oldest_on))
  return `${accounts}; ${count(total)} read so far${from === null ? '' : `, back to ${formatDate(from)}`}.`
}

/** "12 transactions need a category." — null when none does. */
export function unplacedSentence(unplaced: number): string | null {
  if (unplaced <= 0) return null
  return unplaced === 1 ? '1 transaction needs a category.' : `${count(unplaced)} transactions need a category.`
}

/** The way to them (§10.1): the Spending page's Transactions view on the newest month that holds
 *  one, filtered to those that need the reader. */
export function placeLink(card: SpendingFeedOverview): { to: string; text: string } {
  const month = card.counts.unplaced_months[0]
  const query = new URLSearchParams({ section: 'transactions' })
  if (month !== undefined) query.set('month', month)
  query.set('state', 'unplaced')
  return { to: `/spending?${query.toString()}`, text: card.counts.unplaced === 1 ? 'Place it →' : 'Place them →' }
}

/** "Example Bank · Everyday Checking ··1234". */
export function accountName(account: SpendingFeedAccount): string {
  return `${account.institution_name} · ${accountLabel(account)}`
}

export function accountLabel(account: SpendingFeedAccount): string {
  return `${account.name}${account.mask ? ` ··${account.mask}` : ''}`
}

/** Under an account that is also linked through another login (§10.2, §6.1): on its default it is
 *  counted under the other login and fills only the days before that login's history starts;
 *  switched off by the reader it fills nothing; switched on it is counted from both. Null for an
 *  account that is nobody's double. */
export function sameAccountWords(account: SpendingFeedAccount): string | null {
  if (account.same_as === null || account.same_as === undefined) return null
  if (account.counts) {
    return 'Also linked through another login and counted from both. Turn one off if they are the same account.'
  }
  return account.by_default
    ? 'Also linked through another login and counted there. This one is used only for the days before that login’s history starts.'
    : 'Also linked through another login and counted there only. Switched off here, it fills no earlier days.'
}

/** "checking", "credit card": the provider's own type, as the logins table says it. */
export function typeWords(account: SpendingFeedAccount): string {
  return (account.subtype ?? account.kind).replace(/_/g, ' ')
}

/** What has been read for one account (§10.2), its login's feed first: a login that never shares
 *  transactions, or whose history has not arrived, says so before any count. */
export function readWords(account: SpendingFeedAccount, feed: SpendingFeed | undefined): string {
  if (feed?.status === 'none') return 'This login does not share transactions'
  if (feed?.status === 'waiting') return 'History still arriving'
  if (account.transactions === 0) return 'None yet'
  const read = count(account.transactions)
  return account.oldest_on === null ? read : `${read} since ${formatDate(account.oldest_on)}`
}

/** "31 transactions", "1 transaction", "No transactions": how many a list row or a rule places. */
export function countWords(n: number): string {
  if (n === 0) return 'No transactions'
  return n === 1 ? '1 transaction' : `${count(n)} transactions`
}

/** Where a placement sends a transaction, in words: a category's name (a retired one still by its
 *  name), take-home with its person when one is named and still exists, or not counted. */
export function targetWords(
  target: PlacementTarget,
  categoryId: number | null,
  personId: number | null,
  categories: readonly CategoryOut[],
  people: readonly PersonOut[],
): string {
  if (target === 'not_counted') return 'Not counted'
  if (target === 'take_home') {
    const person = people.find((candidate) => candidate.id === personId)
    return person === undefined ? 'Take-home pay' : `Take-home pay, ${person.name}`
  }
  return categories.find((candidate) => candidate.id === categoryId)?.name ?? 'a removed category'
}

/** A rule in words (§10.4): "Example Market → Groceries", "Description contains “city water” → Bills". */
export function ruleWords(rule: SpendingRule, categories: readonly CategoryOut[], people: readonly PersonOut[]): string {
  const where = targetWords(rule.target, rule.category_id, rule.person_id, categories, people)
  const what = rule.match === 'merchant' ? rule.label : `Description contains “${rule.label}”`
  return `${what} → ${where}`
}

/** The category list's title, with its count (§10.3). */
export function mapTitle(n: number): string {
  return `How Plaid’s categories become yours · ${count(n)}`
}

/** The rules' title, with their count (§10.4). */
export function rulesTitle(n: number): string {
  return `Your rules · ${count(n)}`
}

/** A list row under its primary's heading: the detailed half of its label ("Groceries"), or the whole
 *  label when it does not start with the primary. */
export function detailLabel(row: CategoryMapRow): string {
  const prefix = `${row.primary_label} · `
  return row.label.startsWith(prefix) ? row.label.slice(prefix.length) : row.label
}

export const compareTitle = 'How it compares with what you entered'

/** The sentence above the comparison (§10.5). */
export function compareNote(coveredFrom: string | null): string {
  const reach =
    coveredFrom === null
      ? 'No counting account has a transaction yet.'
      : `Transactions cover these accounts from ${formatDate(coveredFrom)}.`
  return `${reach} A month you entered by hand includes cards and cash the feed cannot see.`
}

/** The two display lines in order, with a dash for a missing side. */
export function compareCell(entered: string | null, fromTransactions: string | null): [string, string] {
  const side = (value: string | null) => (value === null ? '—' : formatCurrency(value))
  return [side(entered), side(fromTransactions)]
}

/** A two-decimal money string in whole cents, exactly (no float): "-12.5" → -1250. */
function cents(value: string): number {
  const trimmed = value.trim()
  const negative = trimmed.startsWith('-')
  const [whole, fraction = ''] = (negative ? trimmed.slice(1) : trimmed).split('.')
  const magnitude = Number(whole || '0') * 100 + Number((fraction + '00').slice(0, 2))
  return negative ? -magnitude : magnitude
}

/** How far apart the two sides are, as money, when that is more than a dollar; null otherwise. A
 *  missing side counts as nothing on that side: an entered amount with no transactions behind it is
 *  the gap the table is there to show. */
export function compareDifference(entered: string | null, fromTransactions: string | null): string | null {
  if (entered === null && fromTransactions === null) return null
  const gap = Math.abs(cents(entered ?? '0') - cents(fromTransactions ?? '0'))
  if (gap <= 100) return null
  return formatCurrency(gap / 100)
}
