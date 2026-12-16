import { SettingStatus } from './SettingsSummary'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createFeedToken, feedUrl, fetchFeedTokens, revokeFeedToken } from '../../api/calendarFeed'
import { ApiError } from '../../api/client'
import { fetchAppSettings, putAppSettings } from '../../api/settings'
import type { AppSettingsOut, FeedTokenOut } from '../../types/api'
import { formatDate, formatDateTime } from '../../utils/format'
import InfoHint from '../InfoHint'
import { useConfirm } from '../feedback/confirm'
import BusyButton from '../feedback/BusyButton'
import { SaveButton } from '../feedback/SaveButton'
import { SaveStatus } from '../feedback/SaveStatus'
import { useSaveState } from '../feedback/useSaveState'
import { useToast } from '../ToastProvider'
import { FeedBanner } from '../shell/Feed'
import '../panels.css'
import './settings.css'
import SettingsGhost from './SettingsGhost'
import { WARM, warmSource } from './settingsPrefetch'

function message(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback
}

const MIN_DAY = 1
const MAX_DAY = 28

/**
 * The Settings Calendar-feed card (2026-09-03 calendar spec §11–§12): subscription links
 * (create → the URL shown ONCE with Copy; list with created / last used / Revoke) and the
 * monthly-update reminder day. The token plaintext lives in component state only while the
 * "shown once" panel is open; nothing here ever asks the server for it again.
 */
export default function CalendarFeedCard() {
  const [tokens, setTokens] = useState<FeedTokenOut[] | null>(null)
  const [settings, setSettings] = useState<AppSettingsOut | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [labelBox, setLabelBox] = useState('')
  const [fresh, setFresh] = useState<{ label: string; url: string } | null>(null)
  const [dayBox, setDayBox] = useState('')
  const [dayError, setDayError] = useState<string | null>(null)
  const dayState = useSaveState({ dirty: settings !== null && dayBox !== String(settings.calendar_update_due_day) })
  const [pending, setPending] = useState<'create' | number | null>(null)
  const busy = pending !== null
  const seqRef = useRef(0)
  const toast = useToast()
  const ask = useConfirm()
  const cardRef = useRef<HTMLElement>(null)
  const focusLinkForm = useRef(false)

  // Creating and dismissing the once-shown URL replace a form, so hand focus to its new box.
  useLayoutEffect(() => {
    if (!focusLinkForm.current) return
    focusLinkForm.current = false
    cardRef.current?.querySelector<HTMLInputElement>('input')?.focus()
  }, [fresh])

  // A plain function over stable setters, called from the effect and from Retry (the
  // LimitsCard idiom — a useCallback here trips preserve-manual-memoization).
  const load = (initial = false, seedDay = true) => {
    const seq = ++seqRef.current
    const source = warmSource(initial)
    return Promise.all([source(WARM.feedTokens, fetchFeedTokens), source(WARM.appSettings, fetchAppSettings)])
      .then(([list, appSettings]) => {
        if (seq !== seqRef.current) return
        setTokens(list)
        if (seedDay) {
          setSettings(appSettings)
          setDayBox(String(appSettings.calendar_update_due_day))
        }
        setError(null)
      })
      .catch((err: unknown) => {
        if (seq !== seqRef.current) return
        setError(message(err, 'Could not load the calendar feed settings.'))
      })
  }

  useEffect(() => {
    load(true)
    // mount-only: a plain function over stable setters (house idiom)
  }, [])

  const create = () => {
    const label = labelBox.trim()
    if (label === '') return
    if (busy) return
    setPending('create')
    setError(null)
    createFeedToken(label)
      .then((created) => {
        focusLinkForm.current = true
        setFresh({ label: created.label, url: feedUrl(created.token) })
        setLabelBox('')
      })
      .catch((err: unknown) => setError(message(err, 'Could not create the feed link.')))
      .finally(() => setPending(null))
  }

  const copy = () => {
    if (fresh === null) return
    navigator.clipboard
      .writeText(fresh.url)
      .then(() => toast.success('Feed URL copied'))
      .catch(() => toast.error('Could not copy — select the URL and copy it by hand'))
  }

  const dismissFresh = () => {
    focusLinkForm.current = true
    setFresh(null)
    load(false, false)
  }

  const revoke = async (token: FeedTokenOut, anchor: HTMLElement) => {
    if (!await ask({
      anchor,
      title: `Revoke the ${token.label} feed link?`,
      body: "Calendars using it stop updating — this can't be undone",
      confirmLabel: 'Revoke link',
    })) return
    setPending(token.id)
    setError(null)
    // No Undo: the plaintext is gone for good, which is the point of revoking.
    revokeFeedToken(token.id)
      .then(() => {
        toast.success(`Revoked the ${token.label} link — calendars using it will stop updating`)
        void load(false, false)
        cardRef.current?.querySelector<HTMLInputElement>('input')?.focus()
      })
      .catch((err: unknown) => setError(message(err, 'Could not revoke the link.')))
      .finally(() => setPending(null))
  }

  const saveDay = () => {
    const day = Number(dayBox)
    if (!Number.isInteger(day) || day < MIN_DAY || day > MAX_DAY) {
      setDayError(`Pick a day between ${MIN_DAY} and ${MAX_DAY} — every month has one.`)
      return
    }
    setDayError(null)
    void dayState.run(async () => {
      const saved = await putAppSettings({ calendar_update_due_day: day })
      setSettings(saved)
      setDayBox(String(saved.calendar_update_due_day))
    })
  }

  return (
    <section ref={cardRef} className="card span-12" id="calendar" role="region" aria-label="Calendar feed">
      <SettingStatus target="?section=integrations#calendar" title="Calendar feed"
        value={error ? 'Unavailable' : !tokens ? 'Loading…' : !tokens.length ? 'Not set up' : tokens.length + (tokens.length === 1 ? ' active link' : ' active links')}
        detail="Private calendar subscription" action={error ? 'Review feed' : tokens?.length ? 'Manage links' : 'Create a link'}
        attention={!!error} />
      <h2 className="eyebrow">
        Calendar feed
        <InfoHint text="Subscribe your phone or desktop calendar to the dashboard's events — vests, paydays, deadlines, your own reminders — with amounts. The link is the credential: anyone holding it can read the feed." />
      </h2>
      <FeedBanner error={error} retry={() => load()} retryLabel="Retry loading the calendar feed" />
      {tokens === null && error === null && <SettingsGhost height={357} />}
      {tokens !== null && (
        <>
          {/* The two forms pair on the span-12 card (2026-09-06 spec §3.3); the token
              table and the warning sentence run its full width below them. */}
          <div className="feed-forms">
            {fresh !== null ? (
              <div className="settings-card-form feed-fresh" role="status">
                <label>
                  Feed URL
                  {/* Selectable on focus, never editable: the value is a credential the user
                      has to get out of the page in one piece, and this is its only showing. */}
                  <input
                    className="field-input feed-url"
                    aria-label="Feed URL"
                    readOnly
                    value={fresh.url}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                </label>
                <p className="settings-note">
                  Copy it now — this link for <strong>{fresh.label}</strong> is shown once. Paste it
                  into your calendar app as a subscription (Google: Other calendars → From URL;
                  Apple: File → New Calendar Subscription).
                </p>
                <div className="settings-card-actions">
                  <button type="button" className="button button-primary" onClick={copy}>
                    Copy
                  </button>
                  <button type="button" className="button" onClick={dismissFresh}>
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <form
                className="settings-card-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  create()
                }}
              >
                <label>
                  Label for the new link
                  <input
                    className="field-input"
                    aria-label="Label for the new link"
                    placeholder="phone, laptop…"
                    maxLength={60}
                    value={labelBox}
                    readOnly={busy}
                    onChange={(e) => setLabelBox(e.target.value)}
                  />
                </label>
                <div className="settings-card-actions">
                  <BusyButton
                    type="submit"
                    className="button button-primary"
                    busy={pending === 'create'}
                    inert={(busy && pending !== 'create') || labelBox.trim() === ''}
                  >
                    New feed link
                  </BusyButton>
                </div>
              </form>
            )}
            {settings !== null && (
              <form
                className="settings-card-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  saveDay()
                }}
              >
                <label>
                  Monthly update reminder day
                  {/* A plain box, not type=number with min/max (SettingsPage's three boxes):
                      native constraint validation REFUSES to fire submit at all when the
                      value is out of range, which would make the sentence below unreachable
                      and leave the browser's own bubble as the only feedback. */}
                  <input
                    className="field-input"
                    aria-label="Monthly update reminder day"
                    inputMode="numeric"
                    value={dayBox}
                    readOnly={dayState.status === 'saving'}
                    onChange={(e) => {
                      setDayBox(e.target.value)
                      // Every keystroke retires both sentences under the form: they describe
                      // the value that WAS in the box (SettingsPage's rule).
                      setDayError(null)
                      dayState.clearError()
                    }}
                  />
                </label>
                {/* What the reminder lists (2026-09-23 spec §T6) — on the SAVED day: a typed one
                    is not the day the reminder lands on until it is saved. */}
                <p className="settings-note">
                  The Monthly update reminder lands on day {settings.calendar_update_due_day} of
                  each month and lists what is due:{' '}
                  {/* The balances are always the month's 1st — "that day's" only when it is. */}
                  {settings.calendar_update_due_day === 1 ? 'that day’s balances' : 'that month’s 1st balances'}{' '}
                  and the previous month’s spending and take-home. It shows on the calendar and in the feed (with
                  an alarm three days before). Any day from {MIN_DAY} to {MAX_DAY} — every month
                  has one.
                </p>
                <div className="settings-card-actions">
                  <SaveButton type="submit" className="button button-primary" state={dayState}>Save reminder day</SaveButton>
                  {dayError ? <span role="alert" className="save-status save-status-error">{dayError}</span> : <SaveStatus state={dayState} />}
                </div>
              </form>
            )}
          </div>
          {tokens.length === 0 ? (
            <p className="empty-note">No feed links yet.</p>
          ) : (
            <div className="settings-scroll">
              <table className="data-table feed-table">
                <thead>
                  <tr>
                    <th>Link</th>
                    <th>Created</th>
                    <th>Last used</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {tokens.map((token) => (
                    <tr key={token.id}>
                      <td>{token.label}</td>
                      <td>{formatDate(token.created_at)}</td>
                      <td>
                        {token.last_used_at === null ? 'never' : formatDateTime(token.last_used_at)}
                      </td>
                      <td className="row-actions">
                        <BusyButton
                          type="button"
                          className="button"
                          aria-label={`Revoke the ${token.label} link`}
                          busy={pending === token.id}
                          inert={busy && pending !== token.id}
                          onClick={(event) => void revoke(token, event.currentTarget)}
                        >
                          Revoke
                        </BusyButton>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="settings-note">
            Anyone holding a feed link can read your calendar, amounts included. Revoke a link
            here if it leaks; the calendar app using it stops updating.
          </p>
        </>
      )}
    </section>
  )
}
