import { useId, useRef, useState } from 'react'
import { errorDetail } from '../../../../api/client'
import { putSpendingAccount, type SpendingFeed, type SpendingFeedAccount } from '../../../../api/spendingFeed'
import { useLatest } from '../../../reorder/useLatest'
import { accountLabel, accountName, readWords, sameAccountWords, typeWords } from './spendingWords'
import { useLatestSave } from './useLatestSave'

/** The accounts in their logins' order, one group per login, each with its login's feed. */
function byLogin(accounts: readonly SpendingFeedAccount[], feeds: readonly SpendingFeed[]) {
  const groups: { connectionId: number; feed: SpendingFeed | undefined; accounts: SpendingFeedAccount[] }[] = []
  for (const account of accounts) {
    let group = groups.find((candidate) => candidate.connectionId === account.connection_id)
    if (group === undefined) {
      group = {
        connectionId: account.connection_id,
        feed: feeds.find((candidate) => candidate.connection_id === account.connection_id),
        accounts: [],
      }
      groups.push(group)
    }
    group.accounts.push(account)
  }
  return groups
}

/**
 * Which accounts count as spending (spending-from-transactions spec §10.2): one row per account the
 * Plaid logins list — the login and the account, its type, whether its transactions count, and what
 * has been read. The switch saves on change, one save at a time with the latest choice winning; a
 * refusal puts it back and says why beside it. A feed's failure is said once, under its login's rows.
 * An account that is also linked through another login says so under its name: it is counted once.
 */
export default function CountsTable({
  accounts,
  feeds,
  onSaved,
}: {
  accounts: SpendingFeedAccount[]
  feeds: SpendingFeed[]
  onSaved: (saved: SpendingFeedAccount) => void
}) {
  const saves = useLatestSave<boolean>()
  const [refusals, setRefusals] = useState<Readonly<Record<number, string>>>({})
  const latestAccounts = useLatest(accounts)
  const refusalId = useId()
  // The server's answer to the last save of each account, for a choice that waited behind that save
  // and goes out before the card's accounts carry the answer. Cleared when a new choice starts.
  const answered = useRef(new Map<number, SpendingFeedAccount>())

  const refuse = (id: number, sentence: string | null) =>
    setRefusals((current) => {
      const next = { ...current }
      if (sentence === null) delete next[id]
      else next[id] = sentence
      return next
    })

  // Back to the value the account counts as when the reader has said nothing (`default_counts`) is
  // sent as null: the account goes back ON its default (`by_default` true), which for an account
  // standing behind another login is not the same as an explicit off. Any other choice is the plain
  // boolean.
  const send = (id: number) => (counts: boolean) => {
    refuse(id, null)
    const account =
      answered.current.get(id) ?? latestAccounts.current.find((candidate) => candidate.connection_account_id === id)
    return putSpendingAccount(id, account?.default_counts === counts ? null : counts)
      .then((saved) => {
        answered.current.set(id, saved)
        onSaved(saved)
        return saved.counts
      })
      .catch((err: unknown) => {
        refuse(id, errorDetail(err))
        // What the server held before: the box goes back to it.
        return latestAccounts.current.find((account) => account.connection_account_id === id)?.counts ?? !counts
      })
  }

  return (
    <div className="settings-scroll" role="region" aria-label="Which accounts count as spending" tabIndex={0}>
      <table className="data-table connections-counts-table" aria-label="Which accounts count as spending">
        <thead>
          <tr>
            <th className="col-identity">Account</th>
            <th>Type</th>
            <th>Counts as spending</th>
            <th>Read</th>
          </tr>
        </thead>
        {byLogin(accounts, feeds).map((group) => (
          <tbody key={group.connectionId} data-spending-login={group.connectionId}>
            {group.accounts.map((account) => {
              const id = account.connection_account_id
              const key = String(id)
              const shown = saves.shown(key)
              const refusal = refusals[id] ?? null
              const name = accountName(account)
              const identity = (
                <span className="connections-spending-account">
                  <span>{account.institution_name}<span className="visually-hidden"> · </span></span>
                  {accountLabel(account)}
                </span>
              )
              const double = sameAccountWords(account)
              return (
                <tr key={id} data-spending-account={id}>
                  <td className="col-identity">
                    {double === null ? (
                      identity
                    ) : (
                      // The cell stays a table cell: its two lines stack inside (the logins table's grammar).
                      <div className="connections-account-stack">
                        {identity}
                        <span className="settings-note">{double}</span>
                      </div>
                    )}
                  </td>
                  <td>{typeWords(account)}</td>
                  <td>
                    <span className="connections-fills">
                      <label className="connections-count-label">
                        <span className="connections-phone-label">Counts as spending</span>
                        <input
                          type="checkbox"
                          aria-label={`${name} counts as spending`}
                          checked={shown ?? account.counts}
                          // Never disabled: a save in flight keeps the box under the caret, and a press
                          // made meanwhile waits its turn.
                          aria-busy={shown !== undefined || undefined}
                          aria-invalid={refusal !== null || undefined}
                          aria-describedby={refusal !== null ? `${refusalId}-${id}` : undefined}
                          onChange={(event) => {
                            // A new choice reads the account from the card again, unless a save is
                            // still out, whose answer then sets it anew before the choice goes.
                            answered.current.delete(id)
                            saves.choose(key, event.target.checked, send(id), event.target.checked === account.counts)
                          }}
                        />
                      </label>
                      {refusal !== null && (
                        <span id={`${refusalId}-${id}`} role="alert" className="save-status save-status-error">
                          {refusal}
                        </span>
                      )}
                    </span>
                  </td>
                  <td>{readWords(account, group.feed)}</td>
                </tr>
              )
            })}
            {group.feed?.detail && (
              <tr className="connections-note-row">
                <td colSpan={4} className="connections-status needs-attention">{group.feed.detail}</td>
              </tr>
            )}
          </tbody>
        ))}
      </table>
    </div>
  )
}
