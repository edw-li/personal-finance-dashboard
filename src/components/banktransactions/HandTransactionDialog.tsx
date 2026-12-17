import { useRef, useState } from 'react'
import { addBankTransaction, editBankTransaction, type BankTransaction, type HandTransactionIn } from '../../api/bankTransactions'
import type { CategoryOut, PersonOut } from '../../types/api'
import { canonicalAmount, parseAmount, quantize } from '../../utils/amount'
import { addDays, addMonths } from '../../utils/months'
import { monthName } from '../../utils/timeWords'
import AmountInput from '../AmountInput'
import Dialog from '../dialog/Dialog'
import BusyButton from '../feedback/BusyButton'
import { FormInsetClose } from '../feedback/FormAddSlot'
import { SaveButton } from '../feedback/SaveButton'
import { SaveStatus } from '../feedback/SaveStatus'
import { useFormDialog } from '../feedback/useFormDialog'
import { useSaveState } from '../feedback/useSaveState'
import { decodeWhere, encodeWhere, perPerson, selectOptions, whereOptions, type WhereOption } from './placementWords'
import '../panels.css'

interface Draft {
  spent_on: string
  description: string
  amount: string
  where: string
}

const EMPTY: Draft = { spent_on: '', description: '', amount: '', where: '' }

const same = (a: Draft, b: Draft) =>
  a.spent_on === b.spent_on && a.description === b.description && a.amount === b.amount && a.where === b.where

/** The row's own values, as the form shows them. */
function loaded(row: BankTransaction, people: readonly PersonOut[]): Draft {
  return {
    spent_on: row.spent_on,
    description: row.description,
    amount: row.amount,
    where: encodeWhere(row.placement, perPerson(people)),
  }
}

/** What the server would refuse, said before asking it (the server still has the last word). */
function refusalOf(draft: Draft, month: string, last: string): string | null {
  if (draft.spent_on === '' || draft.spent_on < month || draft.spent_on > last) return `Choose a day in ${monthName(month)}.`
  if (draft.description.trim() === '') return 'Describe the transaction.'
  const parsed = parseAmount(canonicalAmount(draft.amount))
  if (parsed === null) return 'Enter the amount.'
  if (Number(parsed.canonical) === 0) return 'Enter an amount other than zero.'
  if (draft.where === '') return 'Choose where it goes.'
  return null
}

/**
 * The small form behind **Add a transaction** and a hand-added row's **Edit** (2026-12-17 spending from
 * transactions spec §11.4): what no feed can see — cash, a card that is not linked — typed for the month
 * on screen. It owns its button, which opens it for adding; a row's Edit opens it by `editing`. In the
 * form grammar, through useFormDialog: kept mounted, so an add's draft waits while it is put away.
 */
export default function HandTransactionDialog({
  month,
  categories,
  people,
  editing,
  onEditEnd,
  onSaved,
}: {
  /** A first of month, 'YYYY-MM-01': the date must fall in it. */
  month: string
  categories: readonly CategoryOut[]
  people: readonly PersonOut[]
  /** The hand-added row being edited, or null to add. */
  editing: BankTransaction | null
  /** The edit ended, saved or cancelled: the caller sets `editing` back to null. */
  onEditEnd: () => void
  /** The server's answer to an add or an edit. */
  onSaved: (saved: BankTransaction) => void
}) {
  const formRef = useRef<HTMLFormElement>(null)
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const [refusal, setRefusal] = useState<string | null>(null)
  // An edit opens on its row: seen in the render that brings it, and the add's draft back when it ends.
  const [editingId, setEditingId] = useState<number | null>(null)
  const [addDraft, setAddDraft] = useState<Draft>(EMPTY)
  const nextId = editing?.id ?? null
  if (nextId !== editingId) {
    setEditingId(nextId)
    setRefusal(null)
    if (editing !== null) {
      if (editingId === null) setAddDraft(draft)
      setDraft(loaded(editing, people))
    } else {
      setDraft(addDraft)
    }
  }
  const base = editing === null ? EMPTY : loaded(editing, people)
  const saveState = useSaveState({ dirty: !same(draft, base) })
  const last = addDays(addMonths(month, 1), -1)
  const title = editing === null ? 'Add a transaction' : 'Edit transaction'
  const dialog = useFormDialog({
    id: 'spending:hand-transaction',
    formRef,
    editing: editing !== null,
    status: saveState.status,
    title,
    subtitle: monthName(month),
    size: 's',
    onCancelEdit: onEditEnd,
  })
  // Taken apart first: the hooks lint reads every member of an object that carries a ref as a ref.
  const { shown, slotRef, open } = dialog

  const options: WhereOption[] =
    editing === null
      ? [{ value: '', label: 'Choose where it goes', disabled: true }, ...whereOptions(categories, people)]
      : selectOptions(editing, categories, people)

  const set = (field: keyof Draft) => (value: string) => {
    setDraft((current) => ({ ...current, [field]: value }))
    setRefusal(null)
    saveState.clearError()
  }

  const submit = () => {
    const refused = refusalOf(draft, month, last)
    if (refused !== null) {
      setRefusal(refused)
      return
    }
    const where = decodeWhere(draft.where)
    const body: HandTransactionIn = {
      spent_on: draft.spent_on,
      description: draft.description.trim(),
      amount: quantize(parseAmount(canonicalAmount(draft.amount))?.canonical ?? draft.amount, 2),
      target: where.target ?? 'not_counted',
      category_id: where.category_id,
      person_id: where.person_id,
    }
    const row = editing
    void saveState
      .run(() => (row === null ? addBankTransaction(body) : editBankTransaction(row.id, body)))
      .then((saved) => {
        if (saved === undefined) return
        onSaved(saved)
        if (row === null) {
          setDraft(EMPTY)
          setAddDraft(EMPTY)
        } else {
          onEditEnd()
        }
      })
  }

  return (
    <>
      <button ref={slotRef} type="button" className="button" aria-haspopup="dialog" onClick={open}>
        Add a transaction
      </button>
      <Dialog {...dialog.dialogProps}>
        <form
          ref={formRef}
          aria-label={title}
          className="form-inset hand-transaction-form"
          hidden={!shown}
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <div className="form-inset-head">
            <h3 className="form-inset-title">{title}</h3>
          </div>
          <p className="form-rules">Money spent is positive; a refund is negative.</p>
          <div className="form-fields">
            <label className="form-field">
              Date
              <input
                className="field-input"
                type="date"
                min={month}
                max={last}
                value={draft.spent_on}
                onChange={(event) => set('spent_on')(event.target.value)}
              />
            </label>
            <label className="form-field">
              Amount
              <AmountInput value={draft.amount} onValueChange={set('amount')} />
            </label>
            <label className="form-field form-field-wide">
              Description
              <input
                className="field-input"
                maxLength={255}
                value={draft.description}
                onChange={(event) => set('description')(event.target.value)}
              />
            </label>
            <label className="form-field form-field-wide">
              Where it goes
              <select className="field-input" value={draft.where} onChange={(event) => set('where')(event.target.value)}>
                {options.map((option) => (
                  <option key={option.value} value={option.value} disabled={option.disabled}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="form-inset-foot">
            <SaveButton type="submit" className="button button-primary" state={saveState}>
              {editing === null ? 'Add transaction' : 'Save transaction'}
            </SaveButton>
            <FormInsetClose inset={dialog} what="new transaction" />
            {editing !== null && (
              <BusyButton type="button" className="button" inert={saveState.status === 'saving'} onClick={onEditEnd}>
                Cancel
              </BusyButton>
            )}
            <SaveStatus state={saveState} />
            {refusal !== null && (
              <span role="alert" className="save-status save-status-error">
                {refusal}
              </span>
            )}
          </div>
        </form>
      </Dialog>
    </>
  )
}
