import { useEffect, useRef, useState, type RefObject } from 'react'
import { describeError, errorDetail } from '../../../api/client'
import {
  fetchAccountHoldings,
  putAccountMapping,
  type AccountHoldingsOut,
  type ConnectionAccountOut,
  type HoldingOut,
} from '../../../api/connections'
import type { AccountOut } from '../../../types/api'
import { formatCurrency, formatDate, formatShares } from '../../../utils/format'
import Dialog from '../../dialog/Dialog'
import BusyButton from '../../feedback/BusyButton'
import { useConfirm } from '../../feedback/confirm'
import { FeedBanner } from '../../shell/Feed'
import { holdingRefusal, isHoldingSplit, isShareSplit } from './split'
import type { TargetGroup } from './targets'

/** One of the dialog's two account choices: an account id or '', and the name of a stored member the
 *  list no longer offers, until it is chosen again. */
interface Choice {
  account: string
  stale?: string
}

interface Choices {
  /** The symbol chosen, or ''. */
  symbol: string
  holding: Choice
  rest: Choice
  lessLoan: boolean
}

/** What the server said the account held, as the dialog asked for it on opening. */
type Holdings =
  | { status: 'loading' }
  | { status: 'failed'; error: string }
  | { status: 'ready'; data: AccountHoldingsOut }

/** A held symbol as its option says it: its name where there is one, its share count and its price,
 *  each as the server sent it. */
function holdingWords(holding: HoldingOut): string {
  const named = holding.name === null || holding.name === '' ? holding.symbol : `${holding.symbol} (${holding.name})`
  return `${named}: ${formatShares(holding.units)} shares at ${formatCurrency(holding.price)}`
}

/**
 * Split by a holding (2026-12-17 account connections spec §8.6): one brokerage account that holds a
 * position the books keep in a row of its own, such as a treasury fund used as savings. The holding's
 * value goes to one account and the rest of the account to the other, so the two add up to what was
 * read; with the box ticked, what is borrowed on margin comes out of the holding's row. The dialog asks
 * the server for the account's holdings each time it opens, and every figure it shows is one the
 * server divided: nothing here works out money. The choices open as they are stored, or empty — never
 * a guess, since a wrong guess writes money into the wrong row.
 */
export default function HoldingDialog({
  open,
  external,
  targets,
  accountsById,
  returnTo,
  onClose,
  onSaved,
}: {
  open: boolean
  external: ConnectionAccountOut
  targets: TargetGroup[]
  /** Names a stored member the list no longer offers, and the account the preview's amount goes to. */
  accountsById: ReadonlyMap<number, AccountOut>
  returnTo: RefObject<HTMLElement | null>
  onClose: () => void
  onSaved: (saved: ConnectionAccountOut) => void
}) {
  const { mapping } = external
  const storedHolding = mapping.mode === 'split' && isHoldingSplit(mapping.members)
  // The symbol stored, offered in the select even when the last reading no longer holds it.
  const storedSymbol = storedHolding ? mapping.holding_symbol : null

  const seed = (): Choices => {
    const stored = storedHolding ? mapping.members : []
    const offered = new Set(targets.flatMap((group) => group.accounts.map((account) => account.id)))
    // A stored member the list no longer offers is shown as what it is — a choice to make again — and
    // never kept as a hidden id the select cannot show.
    const choice = (kind: 'holding' | 'rest'): Choice => {
      const member = stored.find((entry) => entry.kind === kind)
      if (member === undefined) return { account: '' }
      if (offered.has(member.account_id)) return { account: String(member.account_id) }
      return { account: '', stale: accountsById.get(member.account_id)?.name ?? 'The account' }
    }
    return {
      symbol: storedSymbol ?? '',
      holding: choice('holding'),
      rest: choice('rest'),
      lessLoan: storedHolding && mapping.holding_less_loan,
    }
  }
  const [choices, setChoices] = useState(seed)
  // The choices as the dialog opened on them: anything else is input a close would throw away.
  const [openedOn, setOpenedOn] = useState(choices)
  const [holdings, setHoldings] = useState<Holdings>({ status: 'loading' })
  // Bumped by Retry: the read below runs again.
  const [attempt, setAttempt] = useState(0)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const saveRef = useRef<HTMLButtonElement>(null)
  const ask = useConfirm()

  // Each open starts from what is stored, not from an earlier visit's choices, and asks for the
  // holdings afresh.
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      const seeded = seed()
      setChoices(seeded)
      setOpenedOn(seeded)
      setRefusal(null)
      setHoldings({ status: 'loading' })
    }
  }

  useEffect(() => {
    if (!open) return
    // An answer that lands after the dialog closed, or after a newer read began, is not this one's.
    let current = true
    fetchAccountHoldings(external.id)
      .then((data) => {
        if (current) setHoldings({ status: 'ready', data })
      })
      .catch((err: unknown) => {
        if (current) setHoldings({ status: 'failed', error: describeError(err, 'the holdings') })
      })
    return () => {
      current = false
    }
  }, [open, attempt, external.id])

  const retry = () => {
    setHoldings({ status: 'loading' })
    setAttempt((count) => count + 1)
  }

  const held = holdings.status === 'ready' ? holdings.data.holdings : []
  // Symbols the last reading holds that could not be valued: held, so never said to be sold.
  const unvalued = holdings.status === 'ready' ? holdings.data.unvalued : []
  // No reading has brought holdings yet: the note says when there will be.
  const nothingRead = holdings.status === 'ready' && holdings.data.read_on === null
  // Nothing to choose and nothing stored, so nothing could be saved. A stored split keeps its symbol
  // as a choice, so its accounts and its loan box can still be changed when the account has since
  // sold everything.
  const nothingToChoose = holdings.status === 'ready' && held.length === 0 && storedSymbol === null
  const chosen = held.find((holding) => holding.symbol === choices.symbol)
  const changed =
    choices.symbol !== openedOn.symbol ||
    choices.holding.account !== openedOn.holding.account ||
    choices.rest.account !== openedOn.rest.account ||
    choices.lessLoan !== openedOn.lessLoan
  const stale = choices.holding.stale !== undefined || choices.rest.stale !== undefined
  // Quiet while the holdings are on their way and when there is nothing to choose; a read that failed
  // still lets a stored split's accounts be changed and saved.
  const quiet = stale || holdings.status === 'loading' || nothingToChoose
  // Choices that could not be saved are nothing to lose: closing asks nothing.
  const unsaved = changed && !nothingToChoose

  const update = (patch: Partial<Choices>) => {
    setChoices((current) => ({ ...current, ...patch }))
    setRefusal(null)
  }

  const send = () => {
    setSaving(true)
    putAccountMapping(external.id, {
      mode: 'split',
      invert_sign: mapping.invert_sign,
      members: [
        { account_id: Number(choices.holding.account), kind: 'holding' },
        { account_id: Number(choices.rest.account), kind: 'rest' },
      ],
      holding_symbol: choices.symbol,
      holding_less_loan: choices.lessLoan,
    })
      .then((saved) => {
        onSaved(saved)
        onClose()
      })
      .catch((err: unknown) => setRefusal(errorDetail(err)))
      .finally(() => setSaving(false))
  }

  const save = () => {
    if (quiet || saving) return
    const refused = holdingRefusal(choices.symbol, choices.holding.account, choices.rest.account)
    if (refused !== null) {
      setRefusal(refused)
      return
    }
    // Another kind of split stored here loses its accounts: asked first, beside Save, as one account in
    // place of a split is asked beside the select.
    if (mapping.mode === 'split' && !storedHolding && saveRef.current !== null) {
      void ask({
        anchor: saveRef.current,
        title: isShareSplit(mapping.members)
          ? 'Replace the split by ESPP shares?'
          : `Replace the split across ${mapping.members.length} accounts?`,
        body: 'Its accounts stop being filled from this one.',
        confirmLabel: 'Replace the split',
      }).then((replace) => {
        if (replace) send()
      })
      return
    }
    send()
  }

  const holdingLabel = choices.symbol === '' ? 'The holding goes to' : `${choices.symbol} goes to`

  const field = (which: 'holding' | 'rest', label: string) => {
    const choice = choices[which]
    const staleId = `holding-stale-${external.id}-${which}`
    return (
      <>
        <label className="form-field">
          {label}
          <select
            className="field-input"
            aria-label={label}
            value={choice.account}
            aria-describedby={choice.stale !== undefined ? staleId : undefined}
            onChange={(event) => {
              const picked: Choice = { account: event.target.value }
              update(which === 'holding' ? { holding: picked } : { rest: picked })
            }}
          >
            <option value="">Choose an account</option>
            {targets.map((group) => (
              <optgroup key={group.group} label={group.label}>
                {group.accounts.map((account) => (
                  <option key={account.id} value={String(account.id)}>{account.name}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        {choice.stale !== undefined && (
          <p id={staleId} className="settings-note connections-split-stale">
            {`${choice.stale}, saved here, can no longer be chosen. Choose another account.`}
          </p>
        )}
      </>
    )
  }

  /** The newest reading divided by the chosen holding, every figure as the server sent it. */
  const preview = () => {
    if (holdings.status !== 'ready' || choices.symbol === '') return null
    const { read_on: readOn, loan } = holdings.data
    if (readOn === null) return null
    if (chosen === undefined) {
      // Held but not valued (no count, or no price) is not "held none": the month says the total could
      // not be split, and this says why.
      return (
        <p className="settings-note connections-holding-note">
          {unvalued.includes(choices.symbol)
            ? `Last read ${formatDate(readOn)}: the account's ${choices.symbol} could not be valued.`
            : `Last read ${formatDate(readOn)}: the account held no ${choices.symbol}.`}
        </p>
      )
    }
    const value = choices.lessLoan ? chosen.value_less_loan : chosen.value
    const rest = choices.lessLoan ? chosen.rest_less_loan : chosen.rest
    const target = accountsById.get(Number(choices.holding.account))
    const holdingName = choices.holding.account !== '' && target !== undefined ? target.name : chosen.symbol
    return (
      <>
        <p className="settings-note connections-holding-note">
          {`Last read ${formatDate(readOn)}: ${formatShares(chosen.units)} ${chosen.symbol} shares at ${formatCurrency(chosen.price)}.`}
        </p>
        {loan !== null && Number(loan) !== 0 && (
          <p className="settings-note connections-holding-note">{`Borrowed on margin: ${formatCurrency(loan)}.`}</p>
        )}
        {value === null || rest === null ? (
          <p className="settings-note connections-holding-note">
            What is borrowed is read with the balances: the figures will show after the next read.
          </p>
        ) : (
          <p className="settings-note connections-holding-note">
            {`${holdingName}: ${formatCurrency(value)}. Everything else: ${formatCurrency(rest)}.`}
          </p>
        )}
      </>
    )
  }

  return (
    <Dialog
      id={`settings:holding-${external.id}`}
      open={open}
      title="Split by a holding"
      subtitle={external.name}
      size="m"
      busy={saving}
      unsaved={unsaved}
      returnTo={returnTo}
      onClose={onClose}
    >
      <form
        className="connections-split connections-holding"
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
      >
        <p className="form-rules">
          One total is read from {external.name}. Each month the dashboard values the holding you choose at the
          price the brokerage reports and puts that in its own account; everything else in the account goes to
          the second account, so the two always add up to the total. A purchase or sale of the holding moves
          value between the two from the next read.
        </p>
        {holdings.status === 'loading' && (
          <p className="settings-note connections-holding-note" role="status">Loading the holdings…</p>
        )}
        {holdings.status === 'failed' && (
          <FeedBanner error={holdings.error} retry={retry} retryLabel="Retry loading the holdings" />
        )}
        {nothingRead && (
          <p className="settings-note connections-holding-note">
            The holdings are read with the balances: choose Read balances now, or wait for the next daily read.
          </p>
        )}
        {/* Read, and nothing in it a split could be by (all cash, say): reading again would not help. */}
        {holdings.status === 'ready' && holdings.data.read_on !== null && held.length === 0 && choices.symbol === '' && (
          <p className="settings-note connections-holding-note">
            {`Last read ${formatDate(holdings.data.read_on)}: the account held nothing to split by.`}
          </p>
        )}
        <label className="form-field">
          Holding
          <select
            className="field-input"
            aria-label="Holding"
            value={choices.symbol}
            onChange={(event) => update({ symbol: event.target.value })}
          >
            <option value="">Choose a holding</option>
            {held.map((holding) => (
              <option key={holding.symbol} value={holding.symbol}>{holdingWords(holding)}</option>
            ))}
            {/* The stored symbol stays a choice when the last reading no longer holds it, so the
                select never claims a split the server does not hold. */}
            {storedSymbol !== null && !held.some((holding) => holding.symbol === storedSymbol) && (
              <option value={storedSymbol}>
                {holdings.status !== 'ready'
                  ? storedSymbol
                  : unvalued.includes(storedSymbol)
                    ? `${storedSymbol}: could not be valued when last read`
                    : `${storedSymbol}: none held when last read`}
              </option>
            )}
          </select>
        </label>
        {field('holding', holdingLabel)}
        {field('rest', 'Everything else goes to')}
        <label className="connections-holding-loan">
          <input
            type="checkbox"
            aria-label="Take what is borrowed on margin out of this holding's value"
            checked={choices.lessLoan}
            onChange={(event) => update({ lessLoan: event.target.checked })}
          />
          Take what is borrowed on margin out of this holding's value
        </label>
        {preview()}
        <div className="dialog-foot">
          {/* Quiet until a choice the server no longer accepts is made again, while the holdings are on
              their way, and while none have been read. */}
          <BusyButton ref={saveRef} type="submit" className="button button-primary" busy={saving} inert={quiet}>
            Save split
          </BusyButton>
          {/* Quiet while the save runs, never disabled: it keeps its place in the tab order. */}
          <BusyButton type="button" className="button" inert={saving} onClick={onClose}>
            Cancel
          </BusyButton>
          {refusal !== null && <span role="alert" className="save-status save-status-error">{refusal}</span>}
        </div>
      </form>
    </Dialog>
  )
}
