import type {
  ConnectionAccountOut,
  ConnectionOut,
  PortfolioLinkOut,
  PreviewAwardsOut,
  PreviewCarriedOut,
  PreviewLeftOutOut,
  PreviewRowOut,
  PreviewTilesOut,
} from '../../../api/connections'
import { formatCurrency, formatDate, formatShares } from '../../../utils/format'
import { whenWords } from './words'

// The Portfolio column's and the link dialog's sentences (portfolio positions spec §9), pure so each
// is pinned alone. Nothing here works out money: every figure is the server's, only worded.

/** "A", "A and B", "A, B and C". */
function listWords(names: readonly string[]): string {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

/** A price per share: cents always, and up to the four places the server keeps. */
export function perShare(value: string | null): string {
  if (value === null || value === '') return '—'
  return `$${Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`
}

/** An external account as the page names it: its name and the last digits the provider shows. */
export function accountName(external: ConnectionAccountOut): string {
  return `${external.name}${external.mask ? ` ··${external.mask}` : ''}`
}

/** The one line under the cell's select (§9.1), or null when there is nothing to say. A paused link's
 *  reason comes first: until it is reviewed nothing else on the line is happening. */
export function portfolioNote(external: ConnectionAccountOut): string | null {
  if (!external.portfolio_eligible) return null
  const link = external.portfolio
  if (link === null) {
    const held = external.portfolio_holdings ?? 0
    return held > 0 ? `${plural(held, 'holding', 'holdings')}, not on the page` : null
  }
  if (link.status === 'paused') return link.paused_reason ?? 'Paused'
  if (link.rest_account !== null) return 'divided by your ESPP lots'
  if (link.stand_ins.length > 0) return `${plural(link.stand_ins.length, 'fund', 'funds')} shown as ${listWords(link.stand_ins)}`
  return null
}

/** An awards link's two accounts as one choice. */
export function pairLabel(link: Pick<PortfolioLinkOut, 'account' | 'rest_account'>): string {
  return `${link.account} + ${link.rest_account ?? ''}`
}

/** A Portfolio account in the select; one kept by another brokerage account says which. */
export function optionLabel(label: string, keeper: string | undefined): string {
  return keeper === undefined ? label : `${label} (kept by ${keeper})`
}

/** Every Portfolio label a brokerage account other than `exceptId` keeps, to the account keeping it. */
export function keptBy(logins: readonly ConnectionOut[], exceptId: number): Map<string, string> {
  const kept = new Map<string, string>()
  for (const login of logins) {
    for (const external of login.accounts) {
      if (external.id === exceptId || external.portfolio === null) continue
      kept.set(external.portfolio.account, accountName(external))
      if (external.portfolio.rest_account !== null) kept.set(external.portfolio.rest_account, accountName(external))
    }
  }
  return kept
}

/** Why a linked account's dialog offers no other Portfolio account: a link is not moved in place (the
 *  server refuses it, since the rows it wrote would stay behind as typed rows). `asked` is the account
 *  chosen in the cell (null for a new one): when it is not the link's own, the note says what to do to
 *  keep that one instead. */
export function linkedAccountsNote(
  name: string,
  link: Pick<PortfolioLinkOut, 'account' | 'rest_account'>,
  asked: string | null,
): string {
  const how = 'choose Not on Portfolio first, then link it again.'
  if (asked === link.account) {
    return `To keep ${link.rest_account === null ? 'a different Portfolio account' : 'different Portfolio accounts'} up to date, ${how}`
  }
  const kept = link.rest_account === null ? link.account : `${link.account} and ${link.rest_account}`
  return `${name} already keeps ${kept} up to date. To keep ${asked ?? 'a new Portfolio account'} up to date instead, ${how}`
}

export function linkTitle(account: string): string {
  return `Keep ${account} up to date`
}

/** The save button: one account by its name, an awards link's two as "both". */
export function saveLabel(account: string, two: boolean): string {
  return two ? 'Keep both up to date' : linkTitle(account)
}

export function unlinkTitle(link: Pick<PortfolioLinkOut, 'account' | 'rest_account'>): string {
  const named = link.rest_account === null ? link.account : `${link.account} and ${link.rest_account}`
  return `Stop keeping ${named} up to date?`
}

/** "From {institution} · {account name} · read {when}", or undefined before a preview says. */
export function linkSubtitle(
  institution: string | null,
  accountName: string | null,
  readAt: string | null,
  readOn: string | null,
): string | undefined {
  if (institution === null) return undefined
  const when = readAt !== null ? whenWords(readAt) : readOn !== null ? formatDate(readOn) : null
  return [`From ${institution}`, accountName, when === null ? null : `read ${when}`].filter((part) => part !== null).join(' · ')
}

const TILES: { key: keyof PreviewTilesOut; text: string; one?: string }[] = [
  { key: 'same', text: 'stay as they are', one: 'stays as it is' },
  { key: 'shares', text: 'share counts change', one: 'share count changes' },
  { key: 'cost', text: 'average costs change', one: 'average cost changes' },
  { key: 'removed', text: 'no longer held' },
  { key: 'added', text: 'added' },
]

/** The five tiles, in the spec's order; one of a kind is said in the singular. */
export function tileWords(tiles: PreviewTilesOut): { key: keyof PreviewTilesOut; count: number; text: string }[] {
  return TILES.map(({ key, text, one }) => ({ key, count: tiles[key], text: tiles[key] === 1 && one !== undefined ? one : text }))
}

/** "Cost basis $1,000.00 → $1,200.00"; a figure the server could not give is a dash. */
export function moneyChange(label: string, before: string | null, after: string | null): string {
  return `${label} ${formatCurrency(before)} → ${formatCurrency(after)}`
}

/** The changes table's last cell (§9.2): what the save does to the row. */
export function whatHappens(row: PreviewRowOut, institution: string): string {
  switch (row.status) {
    case 'same':
      return 'Stays as it is'
    case 'shares': {
      // The total moves with the shares; the average per share is what says the cost changed too.
      const costMoves =
        row.before !== null && row.after !== null && Number(row.before.avg_cost) !== Number(row.after.avg_cost)
      if (row.part === 'espp') return costMoves ? 'Shares and average cost from your ESPP lots' : 'Shares from your ESPP lots'
      // A count the brokerage does not report as it stands says how it is worked out.
      const shares =
        row.stand_in !== null && row.ticker !== null
          ? `Shares from ${institution}’s units, shown as ${row.ticker}`
          : row.part === 'rest'
            ? `Shares are what ${institution} holds less ESPP`
            : `Shares follow ${institution}`
      if (!costMoves) return shares
      if (row.cost_source === 'carried') return `${shares}; cost carried in dollars`
      if (row.cost_source === 'none') return `${shares}; no cost`
      return row.stand_in === null && row.part === 'all' ? `Shares and average cost follow ${institution}` : shares
    }
    case 'cost':
      if (row.cost_source === 'lots') return 'Average cost from your ESPP lots'
      if (row.cost_source === 'carried') return 'Cost carried in dollars'
      return `Average cost follows ${institution}`
    case 'added':
      return row.new_security && row.ticker !== null ? `Added, with ${row.ticker} as a new security` : 'Added'
    case 'removed': {
      if (row.kept) return 'Kept as a typed row'
      const realized = row.realized === null ? '' : `. Its realized gain of ${formatCurrency(row.realized)} stops showing`
      return `Removed: no longer held${realized}`
    }
    case 'left_off':
      return 'Left off the page'
    case 'needs_choice':
      return 'Choose what it is shown as'
    case 'unvalued':
      return 'Left as it is: no price to value it by'
  }
}

/** Under a carried cost's input: what it started from and what was added since. */
export function carriedWords(carried: PreviewCarriedOut | null): string | null {
  if (carried === null) return null
  const since = `${formatCurrency(carried.added)} since`
  const made = carried.before === null ? since : `${formatCurrency(carried.before)} typed + ${since}`
  return carried.estimate ? `${made}, an estimate` : made
}

/** The award shares: what the account holds less what the lots say is ESPP. */
export function awardRestWords(awards: PreviewAwardsOut): string {
  return `${formatShares(awards.held)} held − ${formatShares(awards.lot_units)} ESPP`
}

export function leftOutWords(entry: PreviewLeftOutOut): string {
  return `${entry.symbol}, the account’s cash position (${formatCurrency(entry.value)}), is left off the page.`
}
