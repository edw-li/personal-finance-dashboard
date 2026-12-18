import { useRef, useState } from 'react'
import { GitBranch, Link2, Pencil, Repeat2, Sigma } from 'lucide-react'
import { errorDetail } from '../../../api/client'
import {
  deleteAccountRule,
  putAccountRule,
  type AccountRuleIn,
  type ConnectionsOverviewOut,
  type CoverageMechanism,
} from '../../../api/connections'
import type { AccountOut } from '../../../types/api'
import RowActions from '../../RowActions'
import BusyButton from '../../feedback/BusyButton'
import { useToast } from '../../ToastProvider'
import RuleDialog from './RuleDialog'
import { coverageGroups } from './targets'
import { automaticCount, mechanismWords, ruleWords } from './words'
import SectionHeading from './SectionHeading'

const METHODS = {
  synced: { Icon: Link2, label: 'Linked' },
  estimated: { Icon: GitBranch, label: 'Estimated' },
  rule: { Icon: Repeat2, label: 'Rule' },
  manual: { Icon: Pencil, label: 'Manual' },
  derived: { Icon: Sigma, label: 'Total' },
} satisfies Record<CoverageMechanism, { Icon: typeof Link2; label: string }>

const COUNTED = ['synced', 'estimated', 'rule', 'manual'] as const

function CoverageBreakdown({ counts }: { counts: ConnectionsOverviewOut['counts'] }) {
  return (
    <div className="connections-breakdown">
      <p className="connections-coverage-count">
        <strong>{automaticCount(counts)} of {counts.accounts}</strong> update on their own
      </p>
      <div className="connections-breakdown-plot">
        <div className="connections-bar" aria-hidden="true">
          {COUNTED.map((key) => counts[key] > 0 && (
            <span key={key} data-method={key} style={{ flexGrow: counts[key] }} />
          ))}
        </div>
        <ul>
          {COUNTED.map((key) => (
            <li key={key} data-method={key}>
              {counts[key]} {key === 'rule' && counts[key] !== 1 ? 'rules' : METHODS[key].label.toLowerCase()}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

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
    <section className="card span-12 connections-coverage" id="coverage" tabIndex={-1} aria-labelledby="connections-coverage-title">
      <SectionHeading id="connections-coverage-title" title="How each account updates" />
      {counts.accounts > 0 && <CoverageBreakdown counts={counts} />}
      {groups.length === 0 && <p className="empty-note">No active accounts yet.</p>}
      <div className="settings-scroll" role="region" aria-label="How each account updates" tabIndex={0} hidden={groups.length === 0}>
        <table className="data-table connections-coverage-table" aria-label="How each account updates">
          <thead>
            <tr>
              <th className="col-identity">Account</th>
              <th>Method</th>
              <th>How it updates</th>
              <th><span className="visually-hidden">Actions</span></th>
            </tr>
          </thead>
          {groups.map((group) => (
            <tbody key={group.group}>
              <tr className="accounts-group-row">
                <th scope="rowgroup" colSpan={4}>{group.label}</th>
              </tr>
              {group.rows.map(({ account, coverage, nested }) => {
                const { Icon, label } = METHODS[coverage.mechanism]
                const ruled = coverage.mechanism === 'rule'
                const editable = ruled || coverage.mechanism === 'manual'
                const kind = coverage.rule?.kind
                const locked = pending !== null
                return (
                  <tr key={account.id} data-coverage={account.id} className={nested ? 'component-row' : undefined}>
                    <td className="col-identity">{account.name}</td>
                    <td className="connections-method" data-method={coverage.mechanism}>
                      <span><Icon size={16} aria-hidden="true" />{label}</span>
                    </td>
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
