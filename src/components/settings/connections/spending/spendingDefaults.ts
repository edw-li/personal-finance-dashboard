import type { SpendingFeedAccount } from '../../../../api/spendingFeed'

// What each account counts as by default, as the server has shown it (review finding 7). The API
// takes `counts: null` for "back to the type's default", and only the server knows the type rule
// (an account standing behind another login is off by default yet fills the days before that
// login's history starts: an explicit off or on is not the same thing). So nothing here works the
// default out: an account reported with `by_default: true` shows its default in `counts`, and that
// is remembered for the session (the page's lifetime in this tab), keyed by external account. An
// account first seen already overridden has no known default until the server answers with one.

const known = new Map<number, boolean>()

/** Remembers the default of every account in `accounts` that is on it. */
export function learnSpendingDefaults(accounts: readonly SpendingFeedAccount[]): void {
  for (const account of accounts) {
    if (account.by_default) known.set(account.connection_account_id, account.counts)
  }
}

/** The account's default, or undefined when the session has never seen it on its default. */
export function spendingDefaultOf(connectionAccountId: number): boolean | undefined {
  return known.get(connectionAccountId)
}

export function forgetSpendingDefaultsForTests(): void {
  known.clear()
}
