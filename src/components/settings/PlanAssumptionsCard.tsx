import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { fetchHousehold } from '../../api/household'
import { fetchProfiles } from '../../api/paycheck'
import { fetchAppSettings, putAppSettings } from '../../api/settings'
import type { AppSettingsOut, PaycheckProfileListItem, PersonOut } from '../../types/api'
import { formatCurrency } from '../../utils/format'
import { currentMonthIso } from '../../utils/months'
import { isPlainDecimal, shiftPoint } from '../../utils/percent'
import InfoHint from '../InfoHint'
import { SaveButton } from '../feedback/SaveButton'
import { SaveStatus } from '../feedback/SaveStatus'
import { useSaveState } from '../feedback/useSaveState'
import { FeedBanner } from '../shell/Feed'
import '../panels.css'
import './settings.css'
import SettingsGhost from './SettingsGhost'
import { WARM, warmSource } from './settingsPrefetch'

// The boxes a payload seeds, as pure string math at MODULE scope (SettingsPage's old
// boxesFor, moved with the form): a component-scope helper would make `load` reactive and the
// mount effect would owe it a dependency.
function boxesFor(s: AppSettingsOut) {
  return {
    // Display percent: "0.045000" -> "4.5". Number() only trims the stored quantizer's
    // trailing zeros; the box round-trips through shiftPoint on save, so no float ever
    // reaches the wire.
    swr: String(Number(shiftPoint(s.swr_pct, 2))),
    // A whole year or blank; `== null` also covers a payload from before the key existed.
    planUntil: s.plan_until_year == null ? '' : String(s.plan_until_year),
    ticker: s.espp_ticker ?? '',
    discount: String(Number(shiftPoint(s.espp_discount_pct, 2))),
  }
}

type Boxes = ReturnType<typeof boxesFor>

/** The server's bounds for a lasting plan-until year (api/app_settings.py,
 *  `_validated_plan_until_year`): from NEXT year — a default for the current one would lapse
 *  within months — through the latest year whose December is within 60 years of the current
 *  month, the projection's reach (services/projection.py `max_plan_until_year`: Dec Y sits
 *  (Y − y0)·12 + 12 − m0 months on, so the largest Y with that ≤ 720). Read at save time. */
function planUntilBounds(monthIso: string): { first: number; last: number } {
  const year = Number(monthIso.slice(0, 4))
  const month = Number(monthIso.slice(5, 7))
  return { first: year + 1, last: year + Math.floor((60 * 12 - 12 + month) / 12) }
}

// The BAND is what decides a tier exists, not the rate: an employer who matches the second
// $11,000 at nothing has a policy, and it is one worth reading. The Paycheck profile form
// prints that tier too — two surfaces that dropped different tiers would be describing two
// different arrangements.
const tier = (rate: string | undefined, band: string | undefined, ordinal: string): string =>
  Number(band ?? '0') > 0
    ? // shiftPoint, not rate * 100: the column is a 9dp fraction and float math turns
      // "0.335000000" into 33.500000000000004. formatCurrency for the amount, because the
      // profile form states it to the cent and a rounded twin here would look like a
      // different number.
      `${shiftPoint(rate ?? '0', 2)}% of the ${ordinal} ${formatCurrency(band ?? '0')}`
    : ''

/** The profile form's own sentence (spec §2.3), so the two surfaces describe one policy in one
 *  voice. `?? '0'` covers a snapshot restored from before the columns existed. Not exported:
 *  the shared util that both surfaces will import is a post-merge follow-up, and an export
 *  from a component file only trips react-refresh in the meantime. */
function matchWords(p: PaycheckProfileListItem): string {
  const first = tier(p.match_rate_1, p.match_band_1, 'first')
  const next = tier(p.match_rate_2, p.match_band_2, 'next')
  if (first === '' && next === '') return 'No employer match entered.'
  if (first === '' || next === '') return `${first}${next}`
  return `${first}, then ${next}`
}

/**
 * Plan assumptions (2026-09-06 spec §3.3), replacing the page's inline App settings form: the
 * knobs the Projection, ESPP and Paycheck pages derive from — since the 2026-09-23 spec §R11 also
 * the Projection's lasting "Plan until" year beside the withdrawal rate — saved with a PARTIAL PUT so
 * this card never re-sends the cron or the reminder day it does not show, plus a READ-ONLY
 * per-person employer-match summary — the policy lives on the paycheck profile, and two places
 * to edit one number is how they drift.
 */
export default function PlanAssumptionsCard() {
  const [settings, setSettings] = useState<AppSettingsOut | null>(null)
  const [people, setPeople] = useState<PersonOut[]>([])
  const [profiles, setProfiles] = useState<PaycheckProfileListItem[]>([])
  const [boxes, setBoxes] = useState<Boxes>({ swr: '', planUntil: '', ticker: '', discount: '' })
  const [loadError, setLoadError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const saveState = useSaveState({ dirty: settings !== null && JSON.stringify(boxes) !== JSON.stringify(boxesFor(settings)) })
  const saving = saveState.status === 'saving'
  const seqRef = useRef(0)

  // A plain function over stable setters, called from the effect and from Retry (the
  // LimitsCard idiom — a useCallback here trips preserve-manual-memoization). All-or-nothing,
  // the SystemCard contract: this card is ONE reading of the plan, and a match summary
  // standing on a profile read that failed beside a fresh settings read would be a card of two
  // instants.
  const load = (initial = false) => {
    const seq = ++seqRef.current
    const source = warmSource(initial)
    Promise.all([
      source(WARM.appSettings, fetchAppSettings),
      source(WARM.profiles, fetchProfiles),
      source(WARM.household, fetchHousehold),
    ])
      .then(([stored, rows, household]) => {
        if (seq !== seqRef.current) return
        setSettings(stored)
        setBoxes(boxesFor(stored))
        setProfiles(rows)
        setPeople(household.people)
        setLoadError(null)
      })
      .catch((err: unknown) => {
        if (seq !== seqRef.current) return
        setLoadError(err instanceof ApiError ? err.message : 'Could not load the plan assumptions.')
      })
  }

  useEffect(() => {
    load(true)
    // mount-only: a plain function over stable setters (house idiom)
  }, [])

  // Every keystroke retires both sentences under the form: they describe the values that WERE
  // in the boxes.
  const edit = (key: keyof Boxes) => (value: string) => {
    setBoxes((current) => ({ ...current, [key]: value }))
    saveState.clearError()
    setFormError(null)
  }

  const save = () => {
    // BEFORE Number(): shiftPoint hands "1e-3" back untouched and Decimal("1e-3") is a
    // perfectly legal 0.001 server-side, so the box would silently store a rate 100x off with
    // no 422 anywhere on the round trip (src/utils/percent.ts).
    if (!isPlainDecimal(boxes.swr) || !isPlainDecimal(boxes.discount)) {
      setFormError('Enter a plain decimal (no exponents).')
      return
    }
    const rate = Number(boxes.swr)
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      // Worded in the BOX's vocabulary. The server says "must be a fraction between 0 and 1",
      // which is the stored value's — quoted here it would call a 4.5 too big.
      setFormError('Must be between 0 and 100.')
      return
    }
    // Blank clears the stored year (the Projection falls back to its horizon's last December);
    // otherwise four plain digits inside the server's bounds, said in the same words. Only a year
    // the reader CHANGED is checked and sent (spec-review M8(d)): one stored last year that the
    // calendar has since caught up with must not block saving the assumptions beside it.
    const planText = boxes.planUntil.trim()
    const planChanged = planText !== (settings?.plan_until_year == null ? '' : String(settings.plan_until_year))
    const { first, last } = planUntilBounds(currentMonthIso())
    const planUntil = planText === '' ? null : Number(planText)
    if (planChanged && planUntil !== null && (!/^\d{4}$/.test(planText) || planUntil < first || planUntil > last)) {
      setFormError(`Must be a year from ${first} through ${last}.`)
      return
    }
    const discount = Number(boxes.discount)
    if (!Number.isFinite(discount) || discount < 0 || discount > 15) {
      setFormError('Must be between 0 and 15 — the §423 maximum.')
      return
    }
    // Explicitly null, never undefined: JSON.stringify drops an undefined value, and under the
    // partial PUT a dropped key means "keep" — so "clear the ticker" and "I forgot to send it"
    // would arrive as the same request. The non-empty value travels AS TYPED.
    const ticker = boxes.ticker.trim() === '' ? null : boxes.ticker
    setFormError(null)
    saveState.clearError()
    // ONLY this card's fields (spec §3.5; plan_until_year since the 2026-09-23 spec §R11). The
    // cron and the reminder day belong to other cards; sending them — even as nulls — would
    // revert or clear what those cards saved. The plan-until year goes only when it changed —
    // absent means "keep" — and a cleared one as an explicit null, for the ticker's reason.
    void saveState.run(async () => {
      const saved = await putAppSettings({
      swr_pct: shiftPoint(boxes.swr, -2),
      ...(planChanged ? { plan_until_year: planUntil } : {}),
      espp_ticker: ticker,
      espp_discount_pct: shiftPoint(boxes.discount, -2),
    })
      setSettings(saved)
      setBoxes(boxesFor(saved))
    })
  }

  return (
    <>
    <section className="card span-12" id="plan-assumptions" role="region" aria-label="Plan assumptions">
      <h2 className="eyebrow">
        Plan assumptions
        <InfoHint text="The knobs the Projection, ESPP and Paycheck pages derive from. The employer match is set per person on the Paycheck page." />
      </h2>
      <FeedBanner error={loadError} retry={() => load()} retryLabel="Retry loading the plan assumptions" />
      {settings === null && loadError === null && <SettingsGhost height={415} />}
      {settings !== null && (
        <form
          className="settings-card-form"
          onSubmit={(e) => {
            e.preventDefault()
            e.currentTarget.querySelector<HTMLButtonElement>('button[type="submit"]')?.focus()
            save()
          }}
        >
          {/* All four boxes go read-only for the in-flight window, because the PUT response
              RE-SEEDS them: text typed while saving would be overwritten by the echo of the
              older values, next to a fresh "Saved". */}
          <label>
            Withdrawal rate (% / year)
            <input
              className="field-input"
              inputMode="decimal"
              value={boxes.swr}
              disabled={saving}
              onChange={(e) => edit('swr')(e.target.value)}
            />
          </label>
          <label>
            Plan until (year)
            <input
              className="field-input"
              inputMode="numeric"
              value={boxes.planUntil}
              disabled={saving}
              onChange={(e) => edit('planUntil')(e.target.value)}
            />
          </label>
          <label>
            ESPP ticker
            <input
              className="field-input"
              value={boxes.ticker}
              disabled={saving}
              onChange={(e) => edit('ticker')(e.target.value)}
            />
          </label>
          <label>
            ESPP discount (%)
            <input
              className="field-input"
              inputMode="decimal"
              value={boxes.discount}
              disabled={saving}
              onChange={(e) => edit('discount')(e.target.value)}
            />
          </label>
          <p className="settings-note">
            Plan until is the year the Projection checks your money lasts through — blank uses
            its horizon&apos;s last December, and a year set on the Projection page still wins.
            Blank ticker = ESPP page shows &apos;no ticker configured&apos;. The discount prices
            the ESPP modeler, the paycheck pace tick and the tax what-if; 15 % is the §423
            maximum.
          </p>
          <div className="settings-card-actions">
            <SaveButton type="submit" className="button button-primary" state={saveState}>Save assumptions</SaveButton>
            {formError ? <span role="alert" className="save-status save-status-error">{formError}</span> : <SaveStatus state={saveState} />}
          </div>
        </form>
      )}
      {/* Behind the same gate as the form: the read that fills this list is the read that
          failed, and an empty list under a heading reads as "nobody has a match". */}
      {settings !== null && (
        <div className="settings-field">
          <span className="eyebrow">Employer 401(k) match</span>
          <ul className="plan-match-list">
            {people.map((person) => {
              const profile = profiles.find((p) => p.in_force && p.person_id === person.id)
              return (
                <li key={person.id} className="settings-note">
                  {person.name}:{' '}
                  {profile === undefined ? 'no paycheck profile yet' : matchWords(profile)}
                </li>
              )
            })}
          </ul>
          <p className="settings-note">
            Read-only here — the policy is effective-dated on each person&apos;s paycheck profile.{' '}
            <Link to="/paycheck">Set it on the Paycheck page</Link>
          </p>
        </div>
      )}
    </section>
    <aside className="card planning-destinations" aria-label="Where settings are used">
      <h2 className="eyebrow">Where settings are used</h2>
      <div className="planning-usage">
        <strong>Contribution limits</strong>
        <p>Paycheck tracks progress against each year’s limits. Tax scenarios use the limits for the selected tax year.</p>
        <Link to="/paycheck">View Paycheck →</Link>
        <Link to="/taxes?section=whatif">Open tax scenarios →</Link>
      </div>
      <div>
        <strong>Projection · Planning workspace</strong>
        <p>Scenarios start from these saved defaults and can override them.</p>
        {settings && <dl>
          <div><dt>Withdrawal rate</dt><dd>{boxesFor(settings).swr}%</dd></div>
          <div><dt>Plan until</dt><dd>{settings.plan_until_year ?? 'End of horizon'}</dd></div>
        </dl>}
        <Link to="/projection?section=planning">Open planning workspace →</Link>
      </div>
      <div>
        <strong>ESPP · Purchase model</strong>
        {settings && <dl>
          <div><dt>Security</dt><dd>{settings.espp_ticker || 'Not configured'}</dd></div>
          <div><dt>Discount</dt><dd>{boxesFor(settings).discount}%</dd></div>
        </dl>}
        <Link to="/espp">Open ESPP →</Link>
      </div>
      <p className="planning-usage">Historical trend uses recorded balances independently of these assumptions.</p>
    </aside>
    </>
  )
}
