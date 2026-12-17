import { useState, type RefObject } from 'react'
import type { ConnectionOut, ConnectionsOverviewOut } from '../../../api/connections'
import type { PersonOut } from '../../../types/api'
import Dialog from '../../dialog/Dialog'
import BusyButton from '../../feedback/BusyButton'
import type { LoginChoice } from './useLinking'
import { plaidAtLimit, plaidHoldersNote, slotSentence } from './words'

interface Choice {
  value: LoginChoice
  label: string
  /** What it costs, or why it cannot be chosen. */
  note: string
  disabled: boolean
}

function choicesFor(providers: ConnectionsOverviewOut['providers']): Choice[] {
  const { plaid, snaptrade } = providers
  const plaidNote = !plaid.configured ? 'Plaid is not set up on this server.' : slotSentence(plaid)
  const plaidShut = !plaid.configured || plaidAtLimit(plaid)
  return [
    { value: 'bank', label: 'A bank or credit card', note: plaidNote, disabled: plaidShut },
    { value: 'investment', label: 'An investment account that SnapTrade lacks', note: plaidNote, disabled: plaidShut },
    {
      value: 'snaptrade',
      label: 'A brokerage or retirement plan',
      note: snaptrade.configured
        ? 'Does not use a Plaid login. Reconnects every few weeks.'
        : 'SnapTrade is not set up on this server.',
      disabled: !snaptrade.configured,
    },
  ]
}

/**
 * Add a login (2026-12-17 account connections spec §11.3): three choices, each with what it costs said
 * before anything is spent, and whose login it is. Nothing is chosen for the reader — a Plaid login is
 * one of ten for good. Continue closes the dialog and hands the choice to the page, which opens Plaid
 * or leaves for SnapTrade: Plaid's own window must not open under a dialog that makes the page inert.
 */
export default function AddLoginDialog({
  open,
  providers,
  logins,
  people,
  returnTo,
  onClose,
  onContinue,
}: {
  open: boolean
  providers: ConnectionsOverviewOut['providers']
  /** The logins as the overview lists them: a Plaid choice names the institutions already linked. */
  logins: readonly ConnectionOut[]
  people: PersonOut[]
  returnTo: RefObject<HTMLButtonElement | null>
  onClose: () => void
  onContinue: (choice: LoginChoice, personId: number | null) => void
}) {
  const [choice, setChoice] = useState<LoginChoice | null>(null)
  const [person, setPerson] = useState('')
  const choices = choicesFor(providers)
  const picked = choices.find((option) => option.value === choice && !option.disabled) ?? null
  // Said before Plaid's window opens: a second login at one of these is rarely what a reader wants.
  const holders = choice === 'bank' || choice === 'investment' ? plaidHoldersNote(logins) : null

  const close = () => {
    setChoice(null)
    setPerson('')
    onClose()
  }

  return (
    <Dialog id="settings:add-login" open={open} title="Add a login" size="s" returnTo={returnTo} onClose={close}>
      <form
        className="connections-add"
        onSubmit={(event) => {
          event.preventDefault()
          if (picked === null) return
          const personId = picked.value === 'snaptrade' || person === '' ? null : Number(person)
          close()
          onContinue(picked.value, personId)
        }}
      >
        <fieldset className="connections-choices">
          <legend className="form-card-title">What are you linking?</legend>
          {choices.map((option) => (
            <label key={option.value} className="connections-choice" aria-disabled={option.disabled || undefined}>
              <input
                type="radio"
                name="login-kind"
                value={option.value}
                checked={choice === option.value}
                disabled={option.disabled}
                aria-describedby={`login-kind-${option.value}`}
                onChange={() => setChoice(option.value)}
              />
              <span className="connections-choice-text">
                <span>{option.label}</span>
                <span id={`login-kind-${option.value}`} className="settings-note">{option.note}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {holders !== null && <p className="settings-note connections-holders">{holders}</p>}
        {choice === 'snaptrade' ? (
          <p className="settings-note">You choose whose login it is once it arrives.</p>
        ) : (
          <label className="form-field">
            Whose login
            <select className="field-input" value={person} onChange={(event) => setPerson(event.target.value)}>
              <option value="">Joint</option>
              {people.map((entry) => (
                <option key={entry.id} value={String(entry.id)}>{entry.name}</option>
              ))}
            </select>
          </label>
        )}
        <p className="settings-note">
          Use a desktop browser: the bank’s sign-in opens in Plaid’s window, and SnapTrade’s on its own page.
          The dashboard never sees your bank password.
        </p>
        <div className="dialog-foot">
          {/* Quiet until a choice is made, never disabled: it keeps its place in the tab order. */}
          <BusyButton type="submit" className="button button-primary" inert={picked === null}>
            Continue
          </BusyButton>
          <button type="button" className="button" onClick={close}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  )
}
