import { useState, type RefObject } from 'react'
import { errorDetail } from '../../api/client'
import { createTransaction, updateTransaction } from '../../api/portfolio'
import type { SecurityOut, TransactionOut, TransactionUpdate } from '../../types/api'
import { canonicalAmount } from '../../utils/amount'
import { formatCurrency } from '../../utils/format'
import AmountInput from '../AmountInput'
import Dialog from '../dialog/Dialog'
import BusyButton from '../feedback/BusyButton'
import { newAccountNote } from './positionWords'
import './positions.css'

/** What the dialog opens on: a new position (blank, or a duplicate's seed), or the one undated buy
 *  behind a typed line. */
export type TypedPositionTarget =
  | { mode: 'add'; seed?: { security_id: number; account: string; shares: string; avg_cost: string } }
  | { mode: 'edit'; txn: TransactionOut; ticker: string; avg_cost: string }

interface Form {
  security_id: string
  account: string
  shares: string
  avgCost: string
}

/** A stored decimal as a box shows it: "20.0000" → "20". */
function plain(value: string): string {
  return value.includes('.') ? value.replace(/\.?0+$/, '') : value
}

function seed(target: TypedPositionTarget): Form {
  if (target.mode === 'edit') {
    return { security_id: String(target.txn.security_id), account: target.txn.account, shares: plain(target.txn.shares), avgCost: plain(target.avg_cost) }
  }
  const from = target.seed
  return from === undefined
    ? { security_id: '', account: '', shares: '', avgCost: '' }
    : { security_id: String(from.security_id), account: from.account, shares: plain(from.shares), avgCost: plain(from.avg_cost) }
}

/**
 * A typed position (2026-12-18 portfolio positions spec §10.1): one undated buy, added or edited as a
 * holding — a share count and an average cost per share — rather than as a trade. The ledger's own
 * routes write it, so it is an ordinary typed row on Transactions too.
 */
export default function TypedPositionDialog({
  open,
  target,
  securities,
  accounts = null,
  primaryName = null,
  returnTo,
  onClose,
  onSaved,
}: {
  open: boolean
  target: TypedPositionTarget
  securities: SecurityOut[]
  /** The Portfolio account labels the Account box suggests; null while unknown. */
  accounts?: string[] | null
  primaryName?: string | null
  returnTo?: RefObject<HTMLElement | null>
  onClose: () => void
  onSaved: () => void | Promise<void>
}) {
  const [form, setForm] = useState(() => seed(target))
  const [opened, setOpened] = useState(form)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  // Each open starts from its target, not from an earlier visit's typing.
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      const seeded = seed(target)
      setForm(seeded)
      setOpened(seeded)
      setRefusal(null)
    }
  }

  const editing = target.mode === 'edit'
  const changed = JSON.stringify(form) !== JSON.stringify(opened)
  const accountNote = editing ? null : newAccountNote(form.account, accounts, primaryName)
  const set = (field: keyof Form) => (value: string) => {
    setForm((current) => ({ ...current, [field]: value }))
    setRefusal(null)
  }
  const shares = canonicalAmount(form.shares, { expressions: false })
  const avgCost = canonicalAmount(form.avgCost, { expressions: false })
  const total = Number(shares) * Number(avgCost)

  const save = () => {
    if (saving) return
    if (!editing && (form.security_id === '' || form.account.trim() === '')) {
      setRefusal('Choose a security and an account.')
      return
    }
    if (!(Number(shares) > 0)) {
      setRefusal('Enter a share count above zero.')
      return
    }
    if (form.avgCost.trim() === '' || !(Number(avgCost) >= 0)) {
      setRefusal('Enter an average cost per share of zero or more.')
      return
    }
    let request: Promise<unknown>
    if (target.mode === 'edit') {
      if (!changed) {
        onClose()
        return
      }
      const body: TransactionUpdate = { shares }
      // The box holds the AVERAGE cost, fees included: a changed one becomes the buy's price and the
      // fees go, so the line's cost basis is the shares at that average. Left as it is, the price and
      // the fees stay as they were.
      if (form.avgCost !== opened.avgCost) Object.assign(body, { price: avgCost, fees: null })
      request = updateTransaction(target.txn.id, body)
    } else {
      request = createTransaction({
        security_id: Number(form.security_id),
        account: form.account.trim(),
        type: 'buy',
        txn_date: null,
        shares,
        price: avgCost,
        fees: null,
        split_factor: null,
        notes: null,
      })
    }
    setSaving(true)
    request
      .then(() => onSaved())
      .then(() => onClose())
      .catch((err: unknown) => setRefusal(errorDetail(err)))
      .finally(() => setSaving(false))
  }

  return (
    <Dialog
      id="portfolio:typed-position"
      open={open}
      title={editing ? 'Edit position' : 'Add position'}
      subtitle={target.mode === 'edit' ? `${target.ticker} · ${target.txn.account}` : undefined}
      size="m"
      busy={saving}
      unsaved={changed}
      returnTo={returnTo}
      onClose={onClose}
    >
      <form
        className="position-dialog"
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
      >
        <p className="form-rules">
          {editing
            ? 'A holding you keep by hand: its share count and what each share cost on average.'
            : 'A holding you keep by hand, as one buy with no date. Dated buys, sells and splits go on Transactions.'}
        </p>
        <div className="form-fields">
          {!editing && (
            <label className="form-field">
              Security
              <select
                className="field-input"
                aria-label="Security"
                value={form.security_id}
                onChange={(event) => set('security_id')(event.target.value)}
              >
                <option value="">Choose a security</option>
                {securities.map((security) => (
                  <option key={security.id} value={security.id}>
                    {security.ticker}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!editing && (
            <label className="form-field">
              Account
              <input
                className="field-input"
                aria-label="Account"
                list={accounts === null ? undefined : 'position-account-labels'}
                aria-describedby={accountNote === null ? undefined : 'position-account-note'}
                value={form.account}
                onChange={(event) => set('account')(event.target.value)}
              />
              {accounts !== null && (
                <datalist id="position-account-labels">
                  {accounts.map((label) => (
                    <option key={label} value={label} />
                  ))}
                </datalist>
              )}
              {accountNote !== null && (
                <span className="form-field-note" id="position-account-note">{accountNote}</span>
              )}
            </label>
          )}
          <label className="form-field">
            Shares
            <AmountInput kind="shares" aria-label="Shares" value={form.shares} onValueChange={set('shares')} />
          </label>
          <label className="form-field">
            Average cost per share
            <AmountInput kind="plain" aria-label="Average cost per share" value={form.avgCost} onValueChange={set('avgCost')} />
          </label>
        </div>
        {Number.isFinite(total) && form.shares.trim() !== '' && form.avgCost.trim() !== '' && (
          <p className="form-field-note">Cost basis {formatCurrency(total)}</p>
        )}
        {target.mode === 'edit' && target.txn.source === 'import' && (
          <p className="form-field-note">This row came from the spreadsheet: a re-import replaces edits to it.</p>
        )}
        <div className="dialog-foot position-dialog-foot">
          <BusyButton type="submit" className="button button-primary" busy={saving}>
            {editing ? 'Save changes' : 'Add position'}
          </BusyButton>
          <BusyButton type="button" className="button" inert={saving} onClick={onClose}>
            Cancel
          </BusyButton>
          {refusal !== null && <span role="alert" className="save-status save-status-error">{refusal}</span>}
        </div>
      </form>
    </Dialog>
  )
}
