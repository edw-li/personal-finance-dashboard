import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Pencil } from 'lucide-react'
import { fetchBankTransactions } from '../../api/bankTransactions'
import { ApiError, describeError } from '../../api/client'
import { fetchHousehold } from '../../api/household'
import { fetchMonthReview, saveMonthReview } from '../../api/monthReview'
import { fetchSpendingMonth } from '../../api/spending'
import { getSpendingProposal } from '../../api/spendingProposal'
import type { CategoryOut } from '../../types/api'
import { canonicalAmount, isAmount } from '../../utils/amount'
import { formatCurrency, formatMonth } from '../../utils/format'
import { dayName } from '../../utils/timeWords'
import { transactionName } from '../banktransactions/placementWords'
import TransactionsDialog, { type TransactionsDialogInitial } from '../banktransactions/TransactionsDialog'
import BusyButton from '../feedback/BusyButton'
import { readDraft, removeDraft, splitLegacyDraft, writeDraft, type FlowsDraft } from '../monthly/drafts'
import { monthNameOf, monthNotBegun } from '../monthly/monthlyCopy'
import { PayOverride, type Pay } from '../monthly/Overrides'
import { flowsKey } from '../monthly/parts'
import { depositSuggestion, usableSpendingProposal } from '../monthly/spendingSources'
import { canonicalTakeHome, takeHomeStatus } from '../monthly/takeHome'
import { useEntryMode } from '../monthly/useEntryMode'
import './PayDetails.css'

// A pay draft can be picked up in Monthly update. Only a draft created here against
// this exact revision can be saved separately. The wizard owns all combined edits.
interface PayDraft extends FlowsDraft {
  payRevision?: string
  requestId?: string
}
const payKey = (pay: Pay) => flowsKey({ ...pay, amounts: {} })
const getDraft = (month: string) => readDraft<PayDraft>('flows', month)

async function readPay(month: string) {
  const [review, saved, household, proposal, rows] = await Promise.all([
    fetchMonthReview(month), fetchSpendingMonth(month), fetchHousehold(),
    getSpendingProposal(month).then(usableSpendingProposal).catch(() => undefined),
    fetchBankTransactions({ month, takeHome: true, limit: 8 }).catch(() => null),
  ])
  if (review.month !== month || saved.month !== month) throw new Error('Month mismatch')
  const source = proposal?.month === month ? proposal : null
  const people = household.people
  const original: Pay = { netPay: saved.net_pay ?? '', netPayByPerson: saved.net_pay_by_person ?? undefined }
  const suggested = depositSuggestion(source, people.map(p => p.id))
  return {
    review, saved, people, original, source, suggested,
    failed: proposal === undefined || (!!proposal && !source),
    deposits: rows?.month === month ? rows.items : null,
  }
}

type Details = Awaited<ReturnType<typeof readPay>>

function editableDraft(draft: PayDraft | null, data: Details): Pay | null {
  if (!draft?.requestId || draft.payRevision !== data.review.input_revision || draft.amounts !== undefined
    || typeof draft.netPay !== 'string' || !isAmount(draft.netPay) || Number(draft.netPay) < 0) return null
  const split = draft.netPayByPerson
  if (split) {
    const ids = data.people.map(person => person.id)
    if (Object.keys(split).length !== ids.length || !ids.every(id => typeof split[id] === 'string')) return null
    const status = takeHomeStatus(split, ids)
    if (!status.valid || status.total !== draft.netPay) return null
  } else if (data.people.length > 1) return null
  return { netPay: draft.netPay, netPayByPerson: split }
}

export default function PayDetails({ month, categories, onSaved }: {
  month: string; categories: CategoryOut[]; onSaved: () => void
}) {
  const [data, setData] = useState<Details>()
  const [draft, setDraft] = useState<PayDraft | null>(null)
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const [savedMessage, setSavedMessage] = useState('')
  const [dialog, setDialog] = useState<TransactionsDialogInitial>()
  const returnTo = useRef<HTMLElement>(null)
  const saving = useRef(false)
  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState(false)
  const mode = useEntryMode(month, true)
  const drawer = mode.drawer('overview-pay')
  const name = monthNameOf(month)
  const update = `/update?month=${month}&step=spending`
  const reload = () => {
    setError(undefined)
    setData(undefined)
    setConflict(false)
    setAttempt(n => n + 1)
  }

  useEffect(() => {
    let live = true
    readPay(month).then(result => {
      if (!live) return
      splitLegacyDraft(month)
      setDraft(getDraft(month))
      setData(result)
    }).catch(err => {
      if (live) setError(describeError(err, 'take-home pay'))
    })
    return () => { live = false }
  }, [month, attempt])

  if (!data) return <section className="card pay-details" role="status">
    {error ? <>{error} <button className="button" onClick={reload}>Retry</button> <Link to={update}>Open monthly update</Link></>
      : savedMessage || `Checking ${name} pay deposits…`}
  </section>

  const { original, review, saved, source, suggested, people, deposits } = data
  const staged = editableDraft(draft, data)
  const blocked = draft !== null && !staged
  const closed = review.state === 'closed'
  const editable = !blocked && !closed && saved.exists && !monthNotBegun(month)
  const pay = staged ?? (!saved.exists && suggested ? suggested : original)
  const matches = suggested && payKey(original) === payKey(suggested)
  const count = source?.take_home.count
  const unassigned = people.length > 1 && source?.take_home.unassigned_count
  const status = staged ? 'Pay draft' : blocked ? 'Draft in Monthly update' : closed ? 'Closed'
    : !saved.exists && suggested ? 'Suggested from deposits'
    : source?.recorded_automatically && matches ? 'Recorded from deposits'
    : matches ? 'Matches deposits' : original.netPay ? 'Saved pay' : 'No saved pay'

  function draftUnchanged() {
    if (JSON.stringify(getDraft(month)) === JSON.stringify(draft)) return true
    setError('The spending draft changed. Open Monthly update to check the latest values.')
    setConflict(true)
    return false
  }
  function apply(next: Pay) {
    if (!draftUnchanged()) return
    const value: PayDraft & Pay = {
      netPay: canonicalAmount(next.netPay),
      netPayByPerson: next.netPayByPerson ? canonicalTakeHome(next.netPayByPerson) : undefined,
      payRevision: review.input_revision, requestId: crypto.randomUUID(),
    }
    setSavedMessage('')
    setError(undefined)
    if (payKey(value) === payKey(original)) {
      removeDraft('flows', month)
      setDraft(null)
    } else {
      writeDraft('flows', month, value)
      setDraft(value)
    }
  }
  async function save() {
    if (!editable || !staged || !draft?.requestId || saving.current || conflict || !draftUnchanged()) return
    saving.current = true
    setBusy(true)
    setError(undefined)
    try {
      const result = await saveMonthReview(month, {
        request_id: draft.requestId,
        expected_revision: review.input_revision,
        reviewed: { ...review.reviewed, take_home: false },
        close: false,
        spending: { amounts: [], net_pay: staged.netPay, net_pay_by_person: staged.netPayByPerson },
      })
      if (result.month !== month || !result.spending) throw new Error('Save not confirmed')
      if (draftUnchanged()) {
        removeDraft('flows', month)
        setDraft(null)
      }
      // The acknowledged pay is authoritative. Keep the list mounted and its
      // scroll position stable while the overview refreshes its saved figures.
      setData(current => current && ({
        ...current, review: result.review, original: staged,
        source: current.source && { ...current.source, recorded_automatically: false },
      }))
      setSavedMessage(`${name} net pay saved. Spending amounts are unchanged.`)
      onSaved()
    } catch (err) {
      const stale = err instanceof ApiError && err.status === 409
      setConflict(stale)
      setError(stale ? 'This month changed. Compare your draft with the latest figures in Monthly update.'
        : describeError(err, 'the pay correction') + ' Your draft is still here.')
    } finally {
      saving.current = false
      setBusy(false)
    }
  }
  const open = (button: HTMLElement, initial: TransactionsDialogInitial) => {
    returnTo.current = button
    setDialog(initial)
  }

  return <section className="card pay-details" aria-label={`${formatMonth(month)} net pay`} onClickCapture={mode.protectEdit}>
    <div className="pay-details-head">
      <h3 className="eyebrow">{name} net pay</h3><span className="form-pill">{status}</span>
      {editable && <button type="button" className="button" disabled={busy || conflict} {...mode.trigger('overview-pay')}>
        <Pencil size={14} />{drawer && !drawer.folding ? 'Close editor' : `Override ${name} pay`}
      </button>}
    </div>
    <p className="drill-hint">{closed ? 'This month is closed. Make any corrections in Monthly update.'
      : blocked ? 'Review the existing spending draft in Monthly update before changing pay.'
      : !saved.exists ? 'Review pay alongside the other entries in Monthly update before recording this month.'
      : 'Check the deposits below. An override affects this month only and leaves future payroll rules unchanged.'}</p>
    {savedMessage && <p role="status" className="delta-positive">{savedMessage}</p>}
    <div className="pay-totals">
      {pay.netPayByPerson && people.map(p => <div key={p.id}><span>{p.name}</span>
        <strong>{formatCurrency(pay.netPayByPerson?.[p.id])}</strong></div>)}
      <div><span>Household net pay</span><strong>{pay.netPay ? formatCurrency(pay.netPay) : '—'}</strong></div>
    </div>
    {editable && drawer && <PayOverride drawer={drawer} monthName={name} people={people} pay={pay}
      original={original} fromDeposits={suggested} allowClear={false} onApply={apply} />}
    {error && <p role="alert">{error}</p>}
    {editable && staged && <div className="pay-draft">
      <span>Saved pay · {original.netPay ? formatCurrency(original.netPay) : '—'}. Charts show saved figures.
        Saving stops automatic updates to {name} spending and pay.</span>
      <button className="button" disabled={busy || conflict} onClick={() => {
        if (draftUnchanged()) { removeDraft('flows', month); setDraft(null); setError(undefined) }
      }}>Discard draft</button>
      <BusyButton className="button button-primary" busy={busy} inert={conflict} onClick={() => void save()}>Save {name} pay</BusyButton>
    </div>}
    <div className="pay-list-heading">
      <strong>{count ? `${count} pay deposit${count === 1 ? '' : 's'} · ${formatCurrency(source?.take_home.value)} total` : 'Pay deposits'}</strong>
      <button className="text-button" disabled={busy} onClick={e => open(e.currentTarget, { takeHome: true })}>Review deposits</button>
    </div>
    {!!unassigned && <p role="status" className="carried-value">Assign each deposit to a person before using the total.</p>}
    {count && !suggested && !unassigned ? <p className="carried-value">Check the pay breakdown. Enter a figure for each person, including zero for no pay.</p> : null}
    {data.failed || !deposits ? <p className="drill-hint">Deposit details are unavailable. <button className="text-button" onClick={reload}>Retry</button></p>
      : deposits.length === 0 ? <p className="drill-hint">No pay deposits found. You can classify a transaction as take-home pay or check <Link to="/connections#spending">Connections</Link>.</p>
      : <ul className="pay-list">{deposits.map(row => <li key={row.id}>
        <time dateTime={row.spent_on}>{dayName(row.spent_on)}</time>
        <div><strong>{transactionName(row)}</strong><small>{row.account?.name ?? 'Added by hand'}</small></div>
        <span>{people.find(p => p.id === row.placement.person_id)?.name ?? (people.length > 1 ? 'Unassigned' : 'Household')}</span>
        <b>{formatCurrency(-Number(row.amount))}</b>
      </li>)}</ul>}
    {count && deposits && deposits.length < count ? <p className="drill-hint">Showing {deposits.length} of {count}. Review deposits to see them all.</p> : null}
    <div className="pay-detail-links">
      <button className="text-button" disabled={busy} onClick={e => open(e.currentTarget, {})}>See all transactions</button>
      <Link to={update} className="button">Open monthly update</Link>
    </div>
    {dialog && <TransactionsDialog open month={month} people={people} categories={categories}
      initial={dialog} returnTo={returnTo} onClose={changed => {
        setDialog(undefined)
        if (changed) { mode.close(); setSavedMessage(''); reload() }
      }} />}
  </section>
}
