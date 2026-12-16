import { useEffect, useRef, useState } from 'react'
import { describeError } from '../../api/client'
import { cloneLimits, fetchLimits, putLimits } from '../../api/limits'
import type { LimitsOut } from '../../types/api'
import { currentYear } from '../../utils/months'
import AmountInput from '../AmountInput'
import InfoHint from '../InfoHint'
import BusyButton from '../feedback/BusyButton'
import { SaveButton } from '../feedback/SaveButton'
import { SaveStatus } from '../feedback/SaveStatus'
import { useSaveState } from '../feedback/useSaveState'
import { FeedBanner } from '../shell/Feed'
import Segmented from '../shell/Segmented'
import '../panels.css'
import './settings.css'
import SettingsGhost, { SETTINGS_CARD_CHROME_PX } from './SettingsGhost'
import { WARM, warmSource } from './settingsPrefetch'

// The boxes a payload seeds, as pure string math at MODULE scope (SettingsPage's rule):
// the load chain, the PUT echo and the clone echo all apply it, and a component-scope
// helper would make `load` reactive and owe the effect a dependency.
function boxesFor(payload: LimitsOut): Record<string, string> {
  return Object.fromEntries(payload.items.map((item) => [item.key, item.value ?? '']))
}

/**
 * The Settings Contribution-limits card (2026-08-27 spec §5): the per-year registry the
 * pace strip on the Paycheck page measures against.
 *
 * The app ships NO values — the brackets philosophy (spec §2). The five DEFINITIONS come
 * from the server (labels and order are the code's), and every number is the user's. A
 * blank box is not a zero: it saves as an explicit null, which DELETES the row and puts
 * the key back to "not entered" — the state the pace strip renders a call-to-action for.
 */
export default function LimitsCard() {
  // Three years is the whole useful window: last year to clone from, this year to edit,
  // next year to enter in the autumn when the IRS publishes. The SERVER's year (2026-09-23
  // spec §K1): on New Year's Eve in Pacific time the browser's clock may already be in January.
  const thisYear = currentYear()
  const [year, setYear] = useState(thisYear)
  const [items, setItems] = useState<LimitsOut['items'] | null>(null)
  const [boxes, setBoxes] = useState<Record<string, string>>({})
  // Two slots, because they have two different answers (2026-09-05 motion spec §9): a load
  // failure is fixed by asking again; a refused save or a typo is not.
  const [loadError, setLoadError] = useState<string | null>(null)
  const [savedBoxes, setSavedBoxes] = useState<Record<string, string>>({})
  const saveState = useSaveState({ dirty: JSON.stringify(boxes) !== JSON.stringify(savedBoxes) })
  const cloneState = useSaveState({ dirty: false })
  const busy = saveState.status === 'saving' || cloneState.status === 'saving'
  const seqRef = useRef(0)

  // A plain function over stable setters, called from the effect and from Retry — a
  // useCallback here would trip preserve-manual-memoization (SettingsPage's wall).
  const load = (forYear: number, initial = false) => {
    const seq = ++seqRef.current
    warmSource(initial)(WARM.limits(forYear), () => fetchLimits(forYear))
      .then((payload) => {
        if (seq !== seqRef.current) return
        setItems(payload.items)
        setBoxes(boxesFor(payload))
        setSavedBoxes(boxesFor(payload))
        setLoadError(null)
      })
      .catch((err: unknown) => {
        if (seq !== seqRef.current) return
        // The previous year's boxes are DROPPED with the items: this card's whole
        // content is about one year, and boxes left standing under a new year's heading
        // would offer to save last year's numbers into it.
        setItems(null)
        setLoadError(describeError(err, 'the contribution limits'))
      })
  }

  useEffect(() => {
    load(year, true)
    // `year` only: `load` is a plain function over stable setters (house idiom).
  }, [year])

  const pickYear = (next: number) => {
    if (next === year) return
    saveState.clearError()
    cloneState.clearError()
    setLoadError(null)
    setItems(null)
    setYear(next)
  }

  const edit = (key: string) => (value: string) => {
    setBoxes((current) => ({ ...current, [key]: value }))
    // Every keystroke retires the sentence under the form: it describes the values that
    // WERE in the boxes (SettingsPage's rule).
    saveState.clearError()
    cloneState.clearError()
  }

  const save = () => {
    if (items === null) return
    // ALL FIVE keys, every time — a cleared box must DELETE the row, and an omitted key
    // is "leave it alone" server-side. The text travels AS TYPED: the server quantizes
    // and 422s, and a client that pre-empted it would be a second opinion.
    const values = Object.fromEntries(
      items.map((item) => {
        const typed = (boxes[item.key] ?? '').trim()
        return [item.key, typed === '' ? null : typed]
      }),
    )
    void saveState.run(async () => {
      const payload = await putLimits(year, { values })
      setItems(payload.items)
      setBoxes(boxesFor(payload))
      setSavedBoxes(boxesFor(payload))
    })
  }

  const clone = () => void cloneState.run(async () => {
    const payload = await cloneLimits(year, year - 1)
    setItems(payload.items)
    setBoxes(boxesFor(payload))
    setSavedBoxes(boxesFor(payload))
  })

  return (
    <section className="card span-12" id="limits" role="region" aria-label="Contribution limits">
      <div className="limit-year-header">
        <h2 className="eyebrow">
          Contribution limits
          <InfoHint text="Your own per-year caps. The dashboard ships none of its own — enter the year's published figures and the Paycheck page grades your contributions against them. A blank box means 'not entered', which the pace strip says out loud." />
        </h2>
        {/* Keep the year frozen during a write: its response re-seeds the visible fields. */}
        <Segmented variant="toggle" ariaLabel="Limit year" value={String(year)} onChange={value => pickYear(Number(value))}
          options={[thisYear - 1, thisYear, thisYear + 1].map(value => ({ value: String(value), label: value, disabled: busy }))} />
      </div>
      <FeedBanner
        error={loadError}
        retry={() => load(year)}
        retryLabel="Retry loading the contribution limits"
      />
      {/* The year chips above are already on screen, so the ghost is the card minus them too. */}
      {items === null && loadError === null && <SettingsGhost height={415} chrome={SETTINGS_CARD_CHROME_PX + 42} />}
      {items !== null && (
        <form
          className="settings-card-form"
          onSubmit={(e) => {
            e.preventDefault()
            e.currentTarget.querySelector<HTMLButtonElement>('button[type="submit"]')?.focus()
            save()
          }}
        >
          <div className="copy-limits">
            <div id="limit-copy-years">
              <span>Copy from<strong>{year - 1}</strong></span>
              <span aria-hidden="true">→</span>
              <span>Destination year<strong>{year}</strong></span>
            </div>
            <BusyButton type="button" className="button" aria-describedby="limit-copy-years"
              busy={cloneState.status === 'saving'} inert={saveState.status === 'saving'} onClick={clone}>
              {`Clone from ${year - 1}`}
            </BusyButton>
          </div>
          {items.map((item) => (
            <label key={item.key}>
              {item.label}
              <AmountInput
                value={boxes[item.key] ?? ''}
                onValueChange={edit(item.key)}
                placeholder="not entered"
                disabled={busy}
                aria-label={item.label}
              />
            </label>
          ))}
          <p className="settings-note">
            The IRS publishes new figures every year, so the dashboard stores yours rather than
            shipping a table that would be wrong by January. Clearing a box deletes that
            year&apos;s value.
          </p>
          <div className="settings-card-actions">
            <SaveButton type="submit" className="button button-primary" state={saveState} aria-disabled={cloneState.status === 'saving'}>Save limits</SaveButton>
            <SaveStatus state={saveState} />
            <SaveStatus state={cloneState} />
          </div>
        </form>
      )}
    </section>
  )
}
