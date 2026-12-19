import { useState, type RefObject } from 'react'
import { errorDetail } from '../../api/client'
import { patchPosition, type PositionGroupOut, type PositionPatch, type PositionRowOut } from '../../api/positions'
import type { SecurityOut } from '../../types/api'
import { canonicalAmount } from '../../utils/amount'
import { formatCurrency, formatDate, formatShares } from '../../utils/format'
import { todayIso } from '../../utils/months'
import AmountInput from '../AmountInput'
import Dialog from '../dialog/Dialog'
import BusyButton from '../feedback/BusyButton'
import { costFollow, fundName, lapseDay, lapseSentence, rowLabel, sharesFollow } from './positionWords'
import './positions.css'

/** The Shown as select's "nothing chosen yet", for a holding that needs a choice ("" is "itself"). No
 *  ticker can be it. */
const UNCHOSEN = '#choose'

interface Choices {
  shares: 'follow' | 'own'
  sharesValue: string
  sharesKeep: boolean
  /** `carried` sets a carried cost as of today; a carried cost takes no `own`. */
  cost: 'follow' | 'own' | 'carried'
  costValue: string
  costKeep: boolean
  shownAs: string
}

/** A stored decimal as a box shows it: "30.0000000000" → "30". */
function plain(value: string | null | undefined): string {
  if (value === null || value === undefined) return ''
  return value.includes('.') ? value.replace(/\.?0+$/, '') : value
}

function seed(row: PositionRowOut): Choices {
  const carried = row.cost_source === 'carried'
  return {
    shares: row.own_shares === null ? 'follow' : 'own',
    sharesValue: plain(row.own_shares?.value),
    sharesKeep: row.own_shares?.keep ?? false,
    cost: !carried && row.own_cost !== null ? 'own' : 'follow',
    costValue: carried ? plain(row.follows?.cost ?? row.cost_basis) : plain(row.own_cost?.value),
    costKeep: row.own_cost?.keep ?? false,
    shownAs: row.stands_for !== null ? (row.ticker ?? '') : row.needs_choice ? UNCHOSEN : '',
  }
}

/** The PATCH the choices make against what the dialog opened on, and a refusal when a figure is not one. */
function patchFor(row: PositionRowOut, opened: Choices, choices: Choices): { body: PositionPatch } | { refusal: string } {
  const body: PositionPatch = {}
  const number = (raw: string) => canonicalAmount(raw, { expressions: false })
  const sharesChanged =
    choices.shares !== opened.shares ||
    (choices.shares === 'own' && (choices.sharesValue !== opened.sharesValue || choices.sharesKeep !== opened.sharesKeep))
  if (sharesChanged) {
    if (choices.shares === 'follow') body.shares = { mode: 'follow' }
    else {
      const value = number(choices.sharesValue)
      // Kept to six places: less than one millionth of a share would be stored as none.
      if (!(Number(value) >= 0.000001)) return { refusal: 'Enter a share count above zero.' }
      body.shares = { mode: 'own', value, keep: choices.sharesKeep }
    }
  }
  if (row.cost_source === 'carried') {
    if (choices.cost === 'carried') {
      const value = number(choices.costValue)
      if (choices.costValue.trim() === '' || !(Number(value) >= 0)) return { refusal: 'Enter a cost basis of zero or more.' }
      body.cost = { mode: 'carried', value }
    }
  } else {
    const costChanged =
      choices.cost !== opened.cost ||
      (choices.cost === 'own' && (choices.costValue !== opened.costValue || choices.costKeep !== opened.costKeep))
    if (costChanged) {
      if (choices.cost === 'own') {
        const value = number(choices.costValue)
        if (choices.costValue.trim() === '' || !(Number(value) >= 0)) {
          return { refusal: 'Enter an average cost per share of zero or more.' }
        }
        body.cost = { mode: 'own', value, keep: choices.costKeep }
      } else body.cost = { mode: 'follow' }
    }
  }
  if (choices.shownAs !== opened.shownAs && choices.shownAs !== UNCHOSEN) body.shown_as = choices.shownAs
  return { body }
}

/**
 * Edit position (2026-12-18 portfolio positions spec §10.2): a linked holding's figures and settings.
 * Each figure follows the brokerage, or is the reader's own until the 1st of next month unless kept; a
 * carried cost is set as of today instead and becomes the figure of record. Nothing here works out a
 * figure: every number shown is the server's, and the server applies the link again from its newest
 * reading on save.
 */
export default function EditPositionDialog({
  open,
  row,
  group,
  securities,
  returnTo,
  onClose,
  onSaved,
}: {
  open: boolean
  row: PositionRowOut
  group: PositionGroupOut
  /** The Shown as select's tickers. */
  securities: SecurityOut[]
  returnTo?: RefObject<HTMLElement | null>
  onClose: () => void
  /** The page's reload, after a save. */
  onSaved: () => void | Promise<void>
}) {
  const [choices, setChoices] = useState(() => seed(row))
  const [opened, setOpened] = useState(choices)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [saving, setSaving] = useState<'save' | 'leave' | null>(null)
  // Each open starts from what is stored, not from an earlier visit's choices.
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      const seeded = seed(row)
      setChoices(seeded)
      setOpened(seeded)
      setRefusal(null)
    }
  }

  const link = group.link
  const label = rowLabel(row)
  const today = todayIso()
  const id = `position-${row.key}`
  const changed = JSON.stringify(choices) !== JSON.stringify(opened)
  const update = (patch: Partial<Choices>) => {
    setChoices((current) => ({ ...current, ...patch }))
    setRefusal(null)
  }

  const send = (body: PositionPatch, which: 'save' | 'leave') => {
    if (row.position_id === null) return
    setSaving(which)
    patchPosition(row.position_id, body)
      .then(() => onSaved())
      .then(() => onClose())
      // A busy read (409 sync_busy) and a refused figure (422) each answer with a sentence of their own.
      .catch((err: unknown) => setRefusal(errorDetail(err)))
      .finally(() => setSaving(null))
  }

  const save = () => {
    if (saving !== null) return
    const planned = patchFor(row, opened, choices)
    if ('refusal' in planned) {
      setRefusal(planned.refusal)
      return
    }
    if (Object.keys(planned.body).length === 0) {
      onClose()
      return
    }
    send(planned.body, 'save')
  }

  /** The day a figure lapses: a stored one keeps its own day while it is left as it is; a new or changed
   *  one is set today. */
  const untilOf = (stored: PositionRowOut['own_shares'], value: string, openedValue: string, wasOwn: boolean) =>
    wasOwn && stored !== null && stored.until !== null && value === openedValue ? stored.until : lapseDay(today)

  const follows = row.follows
  const sharesWho = sharesFollow(row, link)
  const costWho = costFollow(row, link)
  const sharesUntil = untilOf(row.own_shares, choices.sharesValue, opened.sharesValue, opened.shares === 'own')
  const costUntil = untilOf(row.own_cost, choices.costValue, opened.costValue, opened.cost === 'own')

  /** "Use my own figure", its box, the lapse line and the keep tick. */
  const ownFigure = (which: 'shares' | 'cost', boxLabel: string, until: string, who: string | null) => {
    const value = which === 'shares' ? choices.sharesValue : choices.costValue
    const keep = which === 'shares' ? choices.sharesKeep : choices.costKeep
    const lapseId = `${id}-${which}-lapse`
    return (
      <div className="position-choice-detail">
        <AmountInput
          kind={which === 'shares' ? 'shares' : 'plain'}
          aria-label={boxLabel}
          aria-describedby={lapseId}
          value={value}
          onValueChange={(next) => update(which === 'shares' ? { sharesValue: next } : { costValue: next })}
        />
        <p className="form-field-note" id={lapseId}>{lapseSentence(until, who)}</p>
        <label className="position-keep">
          <input
            type="checkbox"
            checked={keep}
            onChange={(event) => update(which === 'shares' ? { sharesKeep: event.target.checked } : { costKeep: event.target.checked })}
          />
          Keep it after {formatDate(until)}
        </label>
      </div>
    )
  }

  const radio = (name: string, checked: boolean, onPick: () => void, text: string, figure?: string) => (
    <label className="position-choice">
      <input type="radio" name={name} checked={checked} onChange={onPick} />
      <span>
        {text}
        {figure !== undefined && <span className="position-choice-figure">{figure}</span>}
      </span>
    </label>
  )

  const costSection = () => {
    if (follows === null) return null
    const name = `${id}-cost`
    if (row.cost_source === 'carried') {
      return (
        <fieldset className="position-choices">
          <legend className="form-group-title">Cost basis</legend>
          {radio(name, choices.cost !== 'carried', () => update({ cost: 'follow' }), 'Carry my cost forward', formatCurrency(follows.cost))}
          <p className="form-field-note position-choice-note">
            {row.source === 'rest'
              ? 'Each vest adds its shares at the close on the day it vests.'
              : 'Each contribution adds its units at the price of the day it is read.'}
          </p>
          {radio(name, choices.cost === 'carried', () => update({ cost: 'carried' }), 'Set the cost as of today')}
          {choices.cost === 'carried' && (
            <div className="position-choice-detail">
              <AmountInput
                aria-label="Cost basis as of today"
                aria-describedby={`${id}-carried-note`}
                value={choices.costValue}
                onValueChange={(next) => update({ costValue: next })}
              />
              <p className="form-field-note" id={`${id}-carried-note`}>
                Becomes the figure of record and does not lapse: there is nothing else to follow.
              </p>
            </div>
          )}
        </fieldset>
      )
    }
    const noCost = row.cost_source === 'none'
    return (
      <fieldset className="position-choices">
        <legend className="form-group-title">{noCost ? 'Cost basis' : 'Average cost per share'}</legend>
        {noCost
          ? radio(name, choices.cost === 'follow', () => update({ cost: 'follow' }), 'No cost')
          : radio(name, choices.cost === 'follow', () => update({ cost: 'follow' }), `Follow ${costWho ?? ''}`, formatCurrency(follows.avg_cost))}
        {radio(name, choices.cost === 'own', () => update({ cost: 'own' }), 'Use my own figure')}
        {choices.cost === 'own' && ownFigure('cost', 'My average cost per share', costUntil, costWho)}
      </fieldset>
    )
  }

  const showShownAs = row.stands_for !== null || row.needs_choice
  const leaving = !row.left_off

  return (
    <Dialog
      id={`portfolio:position-${row.key}`}
      open={open}
      title="Edit position"
      subtitle={`${label} · ${group.account}`}
      size="m"
      busy={saving !== null}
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
          {row.needs_choice
            ? `${label} is not on the page until you choose what to show it as.`
            : `Cost basis ${formatCurrency(row.cost_basis)} · ${formatShares(row.shares)} shares at ${formatCurrency(row.avg_cost)} average.`}
        </p>
        {follows !== null && (
          <fieldset className="position-choices">
            <legend className="form-group-title">Shares</legend>
            {radio(`${id}-shares`, choices.shares === 'follow', () => update({ shares: 'follow' }), `Follow ${sharesWho}`, formatShares(follows.shares))}
            {radio(`${id}-shares`, choices.shares === 'own', () => update({ shares: 'own' }), 'Use my own figure')}
            {choices.shares === 'own' && ownFigure('shares', 'My share count', sharesUntil, sharesWho)}
          </fieldset>
        )}
        {costSection()}
        {showShownAs && (
          <label className="form-field">
            Shown as
            <select
              className="field-input"
              aria-label="Shown as"
              aria-describedby={`${id}-shown-note`}
              value={choices.shownAs}
              onChange={(event) => update({ shownAs: event.target.value })}
            >
              {row.needs_choice && <option value={UNCHOSEN}>Choose a ticker</option>}
              {!row.needs_choice && <option value="">Itself, priced from each read</option>}
              {securities.map((security) => (
                <option key={security.id} value={security.ticker}>
                  {security.ticker} · {security.name}
                </option>
              ))}
            </select>
            <span className="form-field-note" id={`${id}-shown-note`}>
              {row.stands_for !== null
                ? `${fundName(row.stands_for)} has no public quote: its value is shown as shares of the ticker chosen here.`
                : 'This holding has no public ticker of its own: its value is shown as shares of the ticker chosen here.'}
            </span>
          </label>
        )}
        <div className="dialog-foot position-dialog-foot">
          <BusyButton
            type="button"
            className="button position-dialog-aside"
            busy={saving === 'leave'}
            inert={saving !== null}
            onClick={() => send({ left_off: leaving }, 'leave')}
          >
            {leaving ? 'Leave this holding off the page' : 'Put it back on the page'}
          </BusyButton>
          <BusyButton type="submit" className="button button-primary" busy={saving === 'save'} inert={saving === 'leave'}>
            Save changes
          </BusyButton>
          <BusyButton type="button" className="button" inert={saving !== null} onClick={onClose}>
            Cancel
          </BusyButton>
          {refusal !== null && <span role="alert" className="save-status save-status-error">{refusal}</span>}
        </div>
      </form>
    </Dialog>
  )
}
