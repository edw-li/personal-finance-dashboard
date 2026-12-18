import { ListFilter } from 'lucide-react'
import { useState } from 'react'
import { deleteSpendingRule, type SpendingRule } from '../../../../api/spendingFeed'
import type { CategoryOut, PersonOut } from '../../../../types/api'
import Disclosure from '../../../Disclosure'
import RowActions from '../../../RowActions'
import BusyButton from '../../../feedback/BusyButton'
import { useConfirm } from '../../../feedback/confirm'
import { useToast } from '../../../ToastProvider'
import { failureWords } from '../words'
import { countWords, ruleWords, rulesTitle } from './spendingWords'

/** The rule as a remove names it: a merchant by its name, a description's words in quotes. */
function ruleSubject(rule: SpendingRule): string {
  return rule.match === 'merchant' ? rule.label : `“${rule.label}”`
}

/** The row's kebab, which stays on screen when its menu closes; the item itself if there is none. */
function kebabOf(item: HTMLElement): HTMLElement {
  return item.closest('.row-actions-group')?.querySelector<HTMLElement>('[data-row-more]') ?? item
}

/**
 * Your rules (spending-from-transactions spec §10.4): each rule in words and how many transactions it
 * places now, with Remove in the row's kebab, asked beside it. Rules are made where a transaction is
 * placed, never here.
 */
export default function RulesList({
  rules,
  categories,
  people,
  onRemoved,
}: {
  rules: SpendingRule[]
  /** Every category, retired ones included: a rule names the one it places in. */
  categories: CategoryOut[]
  people: PersonOut[]
  /** A rule went, or may have: the card reads itself again. */
  onRemoved: () => Promise<void>
}) {
  const [removing, setRemoving] = useState<number | null>(null)
  const ask = useConfirm()
  const toast = useToast()
  const title = rulesTitle(rules.length)

  const remove = async (rule: SpendingRule, anchor: HTMLElement) => {
    const subject = ruleSubject(rule)
    const accepted = await ask({
      anchor,
      title: `Remove the rule for ${subject}?`,
      body: 'The transactions it places go back to Plaid’s categories, or wait for you.',
      confirmLabel: 'Remove rule',
    })
    if (!accepted) return
    setRemoving(rule.id)
    try {
      await deleteSpendingRule(rule.id)
      toast.success(`Removed the rule for ${subject}`)
    } catch (err) {
      toast.error(failureWords(err))
    } finally {
      // Removed or not, what the server holds now is what the card should show.
      await onRemoved()
      setRemoving(null)
    }
  }

  return (
    <Disclosure summary={<><ListFilter size={17} aria-hidden="true" />{title}</>} className="connections-spending-part">
      {rules.length === 0 ? (
        <p className="settings-note">
          No rules yet. When you place a transaction, the dashboard offers to do the same with the others like it.
        </p>
      ) : (
        <div className="settings-scroll" role="region" aria-label={title} tabIndex={0}>
          <table className="data-table connections-rules-table" aria-label="Your rules">
            <thead>
              <tr>
                <th className="col-identity">Rule</th>
                <th>Places</th>
                <th><span className="visually-hidden">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {rules.map((rule) => {
                const words = ruleWords(rule, categories, people)
                const locked = removing !== null
                return (
                  <tr key={rule.id} data-rule={rule.id}>
                    <td className="col-identity">{words}</td>
                    <td>{countWords(rule.transactions)}</td>
                    <td className="row-actions">
                      <RowActions
                        name={words}
                        locked={locked}
                        busy={removing === rule.id}
                        danger={
                          <BusyButton
                            type="button"
                            className="button"
                            aria-label={`Remove the rule for ${ruleSubject(rule)}`}
                            inert={locked}
                            // The menu hides its items before this runs, so the question is asked beside
                            // the row's kebab, which stays on screen and takes the caret back.
                            onClick={(event) => void remove(rule, kebabOf(event.currentTarget))}
                          >
                            Remove
                          </BusyButton>
                        }
                      />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Disclosure>
  )
}
