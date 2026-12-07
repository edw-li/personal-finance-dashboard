import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { describeError, errorDetail } from '../../api/client'
import { fetchFollowUps } from '../../api/comp'
import { updatePeriodLogged } from '../../api/espp'
import { undoBatch } from '../../api/lifecycle'
import { createProfileLogged, updateProfileLogged } from '../../api/paycheck'
import BusyButton from '../feedback/BusyButton'
import { caretLost } from '../feedback/focusable'
import { FeedBanner } from '../shell/Feed'
import { useToast } from '../ToastProvider'
import type { EsppFollowUpOut, PaycheckFollowUpOut, ReviewFollowUpsOut } from '../../types/api'
import { formatCurrency, formatCurrencyWhole, formatDate } from '../../utils/format'
import Verdict from './Verdict'

/** One answer, tagged with the review it answers: a strip asked about another review shows
 *  nothing until its own answer lands, never the last review's steps under the new name. */
type Loaded = { eventId: number; data: ReviewFollowUpsOut } | { eventId: number; error: string }

/** The failed read's Retry — its accessible name, and how the caret hand-off finds it. */
const RETRY_LABEL = 'Retry loading the next steps'

/** Where the caret goes once a fresh read of `eventId`'s strip is on screen: the first chip of
 *  `prefer` still there, else any chip left, else the done line's Paycheck link, else — when the
 *  read failed — its Retry, else the strip's heading. Only while the caret is still where the user
 *  left it (`anchor`: the chip pressed, the toast's Undo, the Retry) or fell to <body> with an
 *  element that left — one put elsewhere stays (useDeleteWithUndo's rule). */
interface FocusIntent {
  eventId: number
  prefer: string[]
  anchor: Element | null
}

/** The chips the strip draws, in their order: the paycheck step while it is still to do, then
 *  one per ESPP window. The keys are the chips' `data-follow-up` names. */
function chipKeys(data: ReviewFollowUpsOut): string[] {
  return [
    ...(data.paycheck !== null && !data.paycheck.exists ? ['paycheck'] : []),
    ...data.espp_periods.map((period) => `espp-${period.period_id}`),
  ]
}

/** After `key`'s write: the chips that came after it first, then the ones before it (nearest
 *  first), then `key` itself should the server still offer it. */
function afterWrite(before: string[], key: string): string[] {
  const at = before.indexOf(key)
  return at < 0 ? [key] : [...before.slice(at + 1), ...before.slice(0, at).reverse(), key]
}

/**
 * What a saved review implies elsewhere (2026-12-06 spec §5.4, §8.1): a paycheck profile at the
 * new salary from its effective date — added, or, when a profile already holds that day, moved to
 * the new salary — each open ESPP window's eligible pay recomputed across the raise, and the tax
 * year whose inputs it moves. The server drafts every write; a chip only
 * sends it, through that page's own logged write, so the toast's Undo is that page's Undo too.
 * Tax inputs stay manual — that one is a link, never a write.
 *
 * After a write the strip reads again (the server re-derives what is left), and the chip stays
 * busy until that answer is on screen; the caret then moves on to the next step left. An Undo
 * reads again too, and hands the caret to the chip it brought back.
 *
 * The panel keys the strip by its review (and the salary facts its steps derive from), so a
 * mounted strip follows one review for its whole life, and every read it makes is that review's.
 * An Undo pressed in an older strip's toast reads again into that strip, which is gone; the one
 * on screen read its own steps when it mounted.
 */
export default function ReviewFollowUps({ eventId, label }: { eventId: number; label: string }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  // One write at a time across the strip; the others stand quiet while it runs.
  const [busy, setBusy] = useState<string | null>(null)
  const [failure, setFailure] = useState<{ eventId: number; message: string } | null>(null)
  const toast = useToast()
  const titleId = useId()
  const sectionRef = useRef<HTMLElement>(null)
  const doneLinkRef = useRef<HTMLAnchorElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const focusNext = useRef<FocusIntent | null>(null)
  // The newest read; an older one that answers late (a write's, an Undo's, the last review's —
  // every new review's first read is newer) is dropped rather than painted over it.
  const ticket = useRef(0)

  /** Read review `id`'s strip, and paint the answer if no newer read began meanwhile. */
  const load = useCallback((id: number) => {
    const mine = ++ticket.current
    const land = (next: Loaded) => {
      if (ticket.current === mine) setLoaded(next)
    }
    return fetchFollowUps(id).then(
      (data) => land({ eventId: id, data }),
      (err: unknown) => land({ eventId: id, error: describeError(err, 'the next steps') }),
    )
  }, [])

  useEffect(() => {
    // A new review's strip owes no caret hand-off to the last one's write.
    focusNext.current = null
    void load(eventId)
  }, [eventId, load])

  // The hand-off, once the read it waited for is in the DOM (FocusIntent).
  useLayoutEffect(() => {
    const intent = focusNext.current
    if (intent === null || loaded?.eventId !== intent.eventId) return
    focusNext.current = null
    if (document.activeElement !== intent.anchor && !caretLost()) return
    const section = sectionRef.current
    if (section === null) return
    const chip =
      intent.prefer
        .map((key) => section.querySelector<HTMLElement>(`[data-follow-up="${key}"]`))
        .find((element) => element !== null) ?? section.querySelector<HTMLElement>('[data-follow-up]')
    const retryButton = section.querySelector<HTMLElement>(`button[aria-label="${RETRY_LABEL}"]`)
    ;(chip ?? doneLinkRef.current ?? retryButton ?? headingRef.current)?.focus()
  }, [loaded])

  /** Read again, then hand the caret on (FocusIntent) — if it is still on `anchor`, where it
   *  stood when the user pressed, or lost. */
  const reload = (prefer: string[], anchor: Element | null) => {
    focusNext.current = { eventId, prefer, anchor }
    return load(eventId)
  }

  const current = loaded?.eventId === eventId ? loaded : null

  /** A failed read's Retry: read again, and hand the caret on as a write's read does — to the
   *  steps it brings back, or, should it fail again, nowhere: it stays on the Retry. */
  const retry = () => void reload([], document.activeElement)

  /** A chip's write: quiet siblings while it runs, the server's sentence beside the chips when
   *  it is refused, and a fresh read of what is left when it lands. The chip stays busy until
   *  that read is on screen: released any sooner, a second press would send the same write again
   *  (a second Add is the paycheck router's 409). */
  const run = (key: string, write: () => Promise<{ batchId: string | null }>, done: (batchId: string | null) => void) => {
    if (busy !== null) return
    const before = current !== null && 'data' in current ? chipKeys(current.data) : []
    const anchor = document.activeElement
    setBusy(key)
    setFailure(null)
    void write()
      .then(({ batchId }) => {
        done(batchId)
        return reload(afterWrite(before, key), anchor)
      })
      .catch((err: unknown) => setFailure({ eventId, message: errorDetail(err) }))
      .finally(() => setBusy(null))
  }

  /** The toast's Undo: the logged batch undone, the strip read again with the chip it restores
   *  under the caret, and only then the words. */
  const undoAction = (batchId: string | null, key: string, undone: string) =>
    batchId === null
      ? undefined
      : {
          action: {
            label: 'Undo',
            onAction: () => {
              const anchor = document.activeElement
              return undoBatch(batchId)
                .then(() => reload([key], anchor))
                .then(() => toast.success(undone))
            },
          },
        }

  const addProfile = (paycheck: PaycheckFollowUpOut) =>
    run('paycheck', () => createProfileLogged(paycheck.body), (batchId) =>
      toast.success(
        'Paycheck profile added — review its withholding on Paycheck',
        undoAction(batchId, 'paycheck', `Undone — the ${formatDate(paycheck.effective_date)} paycheck profile is gone`),
      ),
    )

  /** A profile already holds the raise day at another salary — a POST of `body` would 409 on
   *  the date — so the step is that profile's salary, and nothing else on it moves. Its Undo
   *  names the salary it restores when the server said which (`existing_salary`). */
  const updateSalary = (paycheck: PaycheckFollowUpOut, profileId: number) =>
    run('paycheck', () => updateProfileLogged(profileId, { annual_salary: paycheck.body.annual_salary }), (batchId) =>
      toast.success(
        `Updated the ${formatDate(paycheck.effective_date)} paycheck profile to ${formatCurrencyWhole(paycheck.annual_salary)} — review its withholding on Paycheck`,
        undoAction(
          batchId,
          'paycheck',
          `Undone — the ${formatDate(paycheck.effective_date)} paycheck profile is back to ${
            paycheck.existing_salary === null ? 'its earlier salary' : formatCurrencyWhole(paycheck.existing_salary)
          }`,
        ),
      ),
    )

  const updateEligiblePay = (period: EsppFollowUpOut) => {
    const key = `espp-${period.period_id}`
    run(
      key,
      () => updatePeriodLogged(period.period_id, { semi_annual_base: period.suggested_base }),
      (batchId) =>
        toast.success(
          `Updated ${period.label} eligible pay to ${formatCurrency(period.suggested_base)}`,
          undoAction(batchId, key, `Undone — ${period.label} eligible pay is back to ${formatCurrency(period.current_base)}`),
        ),
    )
  }

  // Nothing while the first answer is on its way: a strip that appears with its chips is calmer
  // than a skeleton for a row of buttons.
  if (current === null) return null
  // A failed read — the first, or the one after a write — keeps the strip's frame and heading:
  // the caret a write held has somewhere to land, and the Retry is the way back in.
  const data = 'data' in current ? current.data : null
  const paycheck = data?.paycheck ?? null
  const periods = data?.espp_periods ?? []
  const taxYear = data?.tax_year ?? null
  if (data !== null && paycheck === null && periods.length === 0 && taxYear === null) return null
  // The paycheck step, by what the server found on the raise day: a profile at the new salary
  // already (done), a profile there at another salary (update it), or none yet (add one). All
  // three say the same fact the same way — "Sam: $125,000 from Dec 1, 2030" — and the update
  // shows the salary it overwrites first, as the ESPP chips do ("$A → $B").
  const sameDay = paycheck?.existing_profile_id ?? null
  const profileFact =
    paycheck === null
      ? ''
      : `${paycheck.person_name}: ${
          paycheck.existing_salary === null || paycheck.exists ? '' : `${formatCurrencyWhole(paycheck.existing_salary)} → `
        }${formatCurrencyWhole(paycheck.annual_salary)} from ${formatDate(paycheck.effective_date)}`

  const quiet = (key: string) => busy !== null && busy !== key
  return (
    <section ref={sectionRef} className="comp-followups" aria-labelledby={titleId}>
      {/* Focusable by script only: the caret's last stop when a write leaves nothing to press. */}
      <h3 ref={headingRef} id={titleId} className="comp-detail-title" tabIndex={-1}>
        Next steps for {label}
      </h3>
      {'error' in current && <FeedBanner error={current.error} retry={retry} retryLabel={RETRY_LABEL} />}
      {(paycheck !== null || periods.length > 0) && (
        <div className="chip-row">
          {paycheck !== null &&
            (paycheck.exists ? (
              <p className="comp-followup-done">
                {/* A state, not an action: the profile may have been added here, updated here, or
                    entered on Paycheck long before — the toasts name what was just done. */}
                <span>
                  <Verdict ok />
                  {`Paycheck profile in place — ${profileFact}`}
                </span>{' '}
                <Link ref={doneLinkRef} to="/paycheck">
                  Review its withholding on Paycheck
                </Link>
              </p>
            ) : sameDay !== null ? (
              <BusyButton
                type="button"
                className="button"
                data-follow-up="paycheck"
                busy={busy === 'paycheck'}
                inert={quiet('paycheck')}
                onClick={() => updateSalary(paycheck, sameDay)}
              >
                Update paycheck profile · {profileFact}
              </BusyButton>
            ) : (
              <BusyButton
                type="button"
                className="button"
                data-follow-up="paycheck"
                busy={busy === 'paycheck'}
                inert={quiet('paycheck')}
                onClick={() => addProfile(paycheck)}
              >
                Add paycheck profile · {profileFact}
              </BusyButton>
            ))}
          {periods.map((period) => {
            const key = `espp-${period.period_id}`
            return (
              <BusyButton
                key={key}
                type="button"
                className="button"
                data-follow-up={key}
                busy={busy === key}
                inert={quiet(key)}
                onClick={() => updateEligiblePay(period)}
              >
                Update ESPP eligible pay ·{' '}
                {`${period.label}: ${formatCurrency(period.current_base)} → ${formatCurrency(period.suggested_base)}`}
              </BusyButton>
            )
          })}
        </div>
      )}
      {taxYear !== null && (
        <p className="comp-followup-taxes">
          <Link to={`/taxes?section=inputs&year=${taxYear}`}>Review {taxYear} tax inputs</Link>
          <span className="hint">Tax inputs stay manual — update salary, pay periods left and the checkpoint</span>
        </p>
      )}
      <FeedBanner error={failure?.eventId === eventId ? failure.message : null} />
    </section>
  )
}
