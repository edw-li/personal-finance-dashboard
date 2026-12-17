import { useRef, useState } from 'react'
import { errorDetail } from '../../../api/client'
import {
  deleteAccountRule,
  putAccountRule,
  type AccountRuleIn,
  type ConnectionsOverviewOut,
} from '../../../api/connections'
import type { AccountOut } from '../../../types/api'
import RowActions from '../../RowActions'
import BusyButton from '../../feedback/BusyButton'
import { useToast } from '../../ToastProvider'
import RuleDialog from './RuleDialog'
import { coverageGroups } from './targets'
import { mechanismWords, ruleWords } from './words'

/**
 * How each account updates (2026-12-17 account connections spec §11.4): every active dashboard account
 * in the roster's order and grouping, and its mechanism in words — the answer to "is everything
 * covered". A typed or rule account's kebab sets its rule: the same each month, a monthly step, or
 * typed by hand again. Each change re-reads the overview, so the count under the title follows. A card
 * of the Connections page.
 */
export default function CoverageTable({
  overview,
  accounts,
  onChanged,
}: {
  overview: ConnectionsOverviewOut
  accounts: AccountOut[]
  onChanged: () => Promise<void>
}) {
  const [pending, setPending] = useState<number | null>(null)
  const [stepFor, setStepFor] = useState<AccountOut | null>(null)
  const [stepRefusal, setStepRefusal] = useState<string | null>(null)
  const kebabRef = useRef<HTMLElement | null>(null)
  const toast = useToast()
  const groups = coverageGroups(accounts, overview.coverage)
  const { counts } = overview
  const own = counts.synced + counts.estimated + counts.rule

  const write = (account: AccountOut, request: () => Promise<unknown>, said: string) =>
    (async () => {
      setPending(account.id)
      try {
        await request()
        toast.success(said)
        await onChanged()
        return true
      } catch (err) {
        toast.error(errorDetail(err))
        return false
      } finally {
        setPending(null)
      }
    })()

  const setRule = (account: AccountOut, rule: AccountRuleIn) => {
    const words = ruleWords({ kind: rule.kind, amount: rule.kind === 'monthly_step' ? rule.amount : null })
    return write(account, () => putAccountRule(account.id, rule), `${account.name}: ${words.toLowerCase()}`)
  }

  const saveStep = async (amount: string) => {
    if (stepFor === null) return
    setStepRefusal(null)
    setPending(stepFor.id)
    try {
      await putAccountRule(stepFor.id, { kind: 'monthly_step', amount })
      toast.success(`${stepFor.name}: ${ruleWords({ kind: 'monthly_step', amount }).toLowerCase()}`)
      setStepFor(null)
      await onChanged()
    } catch (err) {
      // A refusal stays in the dialog, beside the amount it is about.
      setStepRefusal(errorDetail(err))
    } finally {
      setPending(null)
    }
  }

  return (
    <section className="card span-12 connections-coverage" id="coverage" aria-labelledby="connections-coverage-title">
      <h2 className="eyebrow" id="connections-coverage-title">How each account updates</h2>
      <p className="settings-note connections-coverage-count">
        {own} of {counts.accounts} update on their own
      </p>
      <div className="settings-scroll" role="region" aria-label="How each account updates" tabIndex={0}>
        <table className="data-table connections-coverage-table" aria-label="How each account updates">
          <thead>
            <tr>
              <th className="col-identity">Account</th>
              <th>How it updates</th>
              <th><span className="visually-hidden">Actions</span></th>
            </tr>
          </thead>
          {groups.map((group) => (
            <tbody key={group.group}>
              <tr className="accounts-group-row">
                <th scope="rowgroup" colSpan={3}>{group.label}</th>
              </tr>
              {group.rows.map(({ account, coverage, nested }) => {
                const ruled = coverage.mechanism === 'rule'
                const editable = ruled || coverage.mechanism === 'manual'
                const kind = coverage.rule?.kind
                const locked = pending !== null
                return (
                  <tr key={account.id} data-coverage={account.id} className={nested ? 'component-row' : undefined}>
                    <td className="col-identity">{account.name}</td>
                    <td className={`connections-mechanism is-${coverage.mechanism}`}>{mechanismWords(coverage)}</td>
                    <td className="row-actions">
                      {editable && (
                        <RowActions name={account.name} locked={locked} busy={pending === account.id}>
                          {kind !== 'carry_forward' && (
                            <BusyButton
                              type="button"
                              className="button"
                              aria-label={`Keep ${account.name} the same each month`}
                              inert={locked}
                              onClick={() => void setRule(account, { kind: 'carry_forward' })}
                            >
                              Keep it the same each month
                            </BusyButton>
                          )}
                          <BusyButton
                            type="button"
                            className="button"
                            aria-label={`Change ${account.name} by an amount each month`}
                            aria-haspopup="dialog"
                            inert={locked}
                            onClick={(event) => {
                              kebabRef.current = event.currentTarget
                                .closest('.row-actions-group')
                                ?.querySelector<HTMLElement>('[data-row-more]') ?? null
                              setStepRefusal(null)
                              setStepFor(account)
                            }}
                          >
                            Change it by an amount each month…
                          </BusyButton>
                          {ruled && (
                            <BusyButton
                              type="button"
                              className="button"
                              aria-label={`Type ${account.name} each month`}
                              inert={locked}
                              onClick={() =>
                                void write(account, () => deleteAccountRule(account.id), `${account.name}: typed each month`)
                              }
                            >
                              Type it each month
                            </BusyButton>
                          )}
                        </RowActions>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          ))}
        </table>
      </div>
      <RuleDialog
        open={stepFor !== null}
        accountName={stepFor?.name ?? ''}
        initial={
          stepFor === null
            ? null
            : (overview.coverage.find((row) => row.account_id === stepFor.id)?.rule?.amount ?? null)
        }
        saving={stepFor !== null && pending === stepFor.id}
        refusal={stepRefusal}
        returnTo={kebabRef}
        onClose={() => setStepFor(null)}
        onSave={(amount) => void saveStep(amount)}
      />
    </section>
  )
}
