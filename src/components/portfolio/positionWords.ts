import type {
  OwnFigureOut,
  PositionGroupOut,
  PositionLeftOutOut,
  PositionLinkOut,
  PositionRowOut,
  StandsForOut,
} from '../../api/positions'
import { formatCurrency, formatDate, formatInstantDate, formatShares } from '../../utils/format'
import { addMonths } from '../../utils/months'
import { whenWords } from '../settings/connections/words'

// Portfolio › Manage › Positions in words (2026-12-18 portfolio positions spec §10), pure so each
// sentence is pinned alone. Nothing here works out a figure: every number is the server's, worded.

/** Where a linked account's link is reviewed: the Connections page opens its dialog on arrival. */
export function reviewPath(link: PositionLinkOut): string {
  return `/connections?portfolio=${link.connection_account_id}`
}

export interface HeadingStatus {
  text: string
  /** `ok` carries a tick, `warn` the warning tone; the words say it either way. */
  tone: 'ok' | 'warn' | 'plain'
  /** When the account was read, for a current link ("read today at 6:00 AM"). */
  when: string | null
}

/** An account heading's status (§10.1). */
export function headingStatus(link: PositionLinkOut | null): HeadingStatus {
  if (link === null) return { text: 'Typed by you', tone: 'plain', when: null }
  if (link.status === 'paused') {
    return { text: link.detail ? `Paused · ${link.detail}` : 'Paused', tone: 'warn', when: null }
  }
  if (link.status === 'stale') {
    const day = link.read_at === null ? 'never' : formatInstantDate(link.read_at)
    return { text: `Last read ${day} · ${link.institution}`, tone: 'warn', when: null }
  }
  const from =
    link.role === 'espp' ? 'ESPP lots' : link.role === 'rest' ? `${link.institution} less ESPP` : link.institution
  return {
    text: `Up to date · ${from}`,
    tone: 'ok',
    when: link.read_at === null ? null : `read ${whenWords(link.read_at)}`,
  }
}

/** "2 holdings (1 left off) · cost $696.00": the left-off count only when there are some. */
export function countWords(group: PositionGroupOut): string {
  const holdings = `${group.holdings} ${group.holdings === 1 ? 'holding' : 'holdings'}`
  const leftOff = group.left_off > 0 ? ` (${group.left_off} left off)` : ''
  return `${holdings}${leftOff} · cost ${formatCurrency(group.cost_basis)}`
}

/** "Example Plan Fund One (PLN1)", or the symbol alone. */
export function fundName(fund: StandsForOut): string {
  return fund.name ? `${fund.name} (${fund.symbol})` : fund.symbol
}

/** What a line's share count follows when the reader's own figure goes. */
export function sharesFollow(row: PositionRowOut, link: PositionLinkOut | null): string {
  const institution = link?.institution ?? 'the brokerage'
  if (row.source === 'espp') return 'your ESPP lots'
  if (row.source === 'rest') return `${institution} less ESPP`
  return institution
}

/** What a line's average cost follows when the reader's own figure goes; null for award shares kept at
 *  no cost, which go back to none. */
export function costFollow(row: PositionRowOut, link: PositionLinkOut | null): string | null {
  if (row.cost_source === 'lots') return 'your ESPP lots'
  if (row.cost_source === 'none') return null
  return link?.institution ?? 'the brokerage'
}

/** The sub-lines under a linked line's name (§10.1). */
export function nameLines(row: PositionRowOut, link: PositionLinkOut | null): string[] {
  const institution = link?.institution ?? 'the brokerage'
  const lines: string[] = []
  if (row.stands_for !== null) lines.push(`stands in for ${fundName(row.stands_for)}`)
  if (row.needs_choice) lines.push('needs a choice: no public ticker to show it as')
  if (row.priced_by_read) lines.push(`priced from ${institution} until the price feed has it`)
  if (row.left_off) lines.push('left off the page')
  if (row.missing_since !== null) lines.push(`not listed by ${institution} since ${formatDate(row.missing_since)}`)
  return lines
}

/** How a line's shares were worked out: a stand-in's plan units at their price over its quote, award
 *  shares as what is held less the ESPP lots. */
export function sharesLines(row: PositionRowOut, link: PositionLinkOut | null): string[] {
  const fund = row.stands_for
  if (fund !== null) {
    return [`${formatShares(fund.units)} plan units × ${formatCurrency(fund.price)}`, `÷ ${formatCurrency(fund.quote)} a share`]
  }
  if (row.source === 'rest' && row.held !== null && row.lot_units !== null) {
    return [`${formatShares(row.held)} at ${link?.institution ?? 'the brokerage'}`, `− ${formatShares(row.lot_units)} ESPP`]
  }
  return []
}

/** Where a line's cost comes from, when it is not simply what the brokerage reports. */
export function costSourceLine(row: PositionRowOut): string | null {
  if (row.cost_source === 'lots') return 'average paid, from your lots'
  if (row.cost_source === 'none') return 'no cost: counted as income'
  if (row.cost_source === 'carried') return row.source === 'rest' ? 'close on each vest day' : 'cost carried in dollars'
  return null
}

/** The tag on a figure of the reader's. */
export function ownTag(figure: OwnFigureOut): string {
  return figure.keep || figure.until === null ? 'yours, kept' : `yours until ${formatDate(figure.until)}`
}

/** The day a figure set on `today` lapses: the 1st of the next month (§5.6). */
export function lapseDay(today: string): string {
  return addMonths(today, 1)
}

/** The line under a figure of one's own in the edit dialog (§10.2); `follows` null goes back to no
 *  cost. */
export function lapseSentence(until: string, follows: string | null): string {
  const back = follows === null ? 'no cost' : `following ${follows}`
  return `Lasts until ${formatDate(until)}: the first read on or after the 1st goes back to ${back}.`
}

export function leftOutSentence(left: PositionLeftOutOut): string {
  return `${left.symbol}, the account's cash position (${formatCurrency(left.value)}), is left off the page.`
}

export const STAND_IN_NOTE = "The plan's funds have no public quote, so each is shown as the public fund it tracks."

/** The note row under an account's heading (§10.1): cash left out, stand-ins, holdings to choose for. */
export function noteLines(group: PositionGroupOut): string[] {
  const lines = group.left_out.map(leftOutSentence)
  if (group.rows.some((row) => row.stands_for !== null)) lines.push(STAND_IN_NOTE)
  const choose = group.rows.filter((row) => row.needs_choice).map((row) => row.name ?? row.ticker ?? 'A holding')
  if (choose.length === 1) {
    lines.push(`${choose[0]} has no public ticker of its own: choose what to show it as under Edit.`)
  } else if (choose.length > 1) {
    lines.push(`${choose.length} holdings have no public ticker of their own (${choose.join(', ')}): choose what to show each as under Edit.`)
  }
  return lines
}

/** A line's name in buttons and toasts: its ticker, or its name while it has none. */
export function rowLabel(row: PositionRowOut): string {
  return row.ticker ?? row.name ?? 'this holding'
}

/** A typed line the Positions tab edits itself: one undated buy (§10.1). Anything else is edited on
 *  Transactions. */
export function isSingleUndatedBuy(row: PositionRowOut): boolean {
  if (row.kind !== 'typed' || row.transactions.length !== 1) return false
  const [only] = row.transactions
  return only.type === 'buy' && only.txn_date === null
}

/** Whether a line carries a figure of the reader's. */
export function hasOwnFigure(row: PositionRowOut): boolean {
  return row.own_shares !== null || row.own_cost !== null
}

/** The note under an Account box (TransactionsPanel's 2026-09-09 audit item 27 sentence): the server
 *  creates an account for a label it does not know, tagged to the primary member. Null while the
 *  roster is unknown, as there. */
export function newAccountNote(typed: string, accounts: string[] | null, primaryName: string | null): string | null {
  const label = typed.trim()
  if (accounts === null || label === '' || accounts.includes(label)) return null
  return `New account '${label}' will be created and assigned to ${primaryName ?? 'the primary member'} — re-tag it in Settings → Accounts`
}
