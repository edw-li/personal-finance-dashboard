import { useEffect, useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { describeError, errorDetail } from '../../api/client'
import { fetchFollowUps } from '../../api/comp'
import { updatePeriodLogged } from '../../api/espp'
import { undoBatch } from '../../api/lifecycle'
import { createProfileLogged, updateProfileLogged } from '../../api/paycheck'
import BusyButton from '../feedback/BusyButton'
import { FeedBanner } from '../shell/Feed'
import { useToast } from '../ToastProvider'
import type { EsppFollowUpOut, PaycheckFollowUpOut, ReviewFollowUpsOut } from '../../types/api'
import { formatCurrency, formatCurrencyWhole, formatDate } from '../../utils/format'
import Verdict from './Verdict'

/** One answer, tagged with the review it answers: a strip asked about another review shows
 *  nothing until its own answer lands, never the last review's steps under the new name. */
type Loaded = { eventId: number; data: ReviewFollowUpsOut } | { eventId: number; error: string }

/**
 * What a saved review implies elsewhere (2026-12-06 spec §5.4, §8.1): a paycheck profile at the
 * new salary from its effective date — added, or, when a profile already holds that day, moved to
 * the new salary — each open ESPP window's eligible pay recomputed across the raise, and the tax
 * year whose inputs it moves. The server drafts every write; a chip only
 * sends it, through that page's own logged write, so the toast's Undo is that page's Undo too.
 * Tax inputs stay manual — that one is a link, never a write.
 */
export default function ReviewFollowUps({ eventId, label }: { eventId: number; label: string }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  // Bumped after a write or its Undo: the server re-derives what is left to do.
  const [revision, setRevision] = useState(0)
  // One write at a time across the strip; the others stand quiet while it runs.
  const [busy, setBusy] = useState<string | null>(null)
  const [failure, setFailure] = useState<{ eventId: number; message: string } | null>(null)
  const toast = useToast()
  const titleId = useId()

  useEffect(() => {
    let alive = true
    fetchFollowUps(eventId).then(
      (data) => {
        if (alive) setLoaded({ eventId, data })
      },
      (err: unknown) => {
        if (alive) setLoaded({ eventId, error: describeError(err, 'the next steps') })
      },
    )
    return () => {
      alive = false
    }
  }, [eventId, revision])

  const refresh = () => setRevision((n) => n + 1)

  /** A chip's write: quiet siblings while it runs, the server's sentence beside the chips when
   *  it is refused, and a fresh read of what is left when it lands. */
  const run = (key: string, write: () => Promise<{ batchId: string | null }>, done: (batchId: string | null) => void) => {
    if (busy !== null) return
    setBusy(key)
    setFailure(null)
    void write()
      .then(({ batchId }) => {
        done(batchId)
        refresh()
      })
      .catch((err: unknown) => setFailure({ eventId, message: errorDetail(err) }))
      .finally(() => setBusy(null))
  }

  const addProfile = (paycheck: PaycheckFollowUpOut) =>
    run('paycheck', () => createProfileLogged(paycheck.body), (batchId) =>
      toast.success(
        'Paycheck profile added — review its withholding on Paycheck',
        batchId === null
          ? undefined
          : {
              action: {
                label: 'Undo',
                onAction: () =>
                  undoBatch(batchId).then(() => {
                    refresh()
                    toast.success(`Undone — the ${formatDate(paycheck.effective_date)} paycheck profile is gone`)
                  }),
              },
            },
      ),
    )

  /** A profile already holds the raise day at another salary — a POST of `body` would 409 on
   *  the date — so the step is that profile's salary, and nothing else on it moves. Its Undo
   *  names the salary it restores when the server said which (`existing_salary`). */
  const updateSalary = (paycheck: PaycheckFollowUpOut, profileId: number) =>
    run('paycheck', () => updateProfileLogged(profileId, { annual_salary: paycheck.body.annual_salary }), (batchId) =>
      toast.success(
        `Updated the ${formatDate(paycheck.effective_date)} paycheck profile to ${formatCurrencyWhole(paycheck.annual_salary)} — review its withholding on Paycheck`,
        batchId === null
          ? undefined
          : {
              action: {
                label: 'Undo',
                onAction: () =>
                  undoBatch(batchId).then(() => {
                    refresh()
                    toast.success(
                      `Undone — the ${formatDate(paycheck.effective_date)} paycheck profile is back to ${
                        paycheck.existing_salary === null ? 'its earlier salary' : formatCurrencyWhole(paycheck.existing_salary)
                      }`,
                    )
                  }),
              },
            },
      ),
    )

  const updateEligiblePay = (period: EsppFollowUpOut) =>
    run(
      `espp-${period.period_id}`,
      () => updatePeriodLogged(period.period_id, { semi_annual_base: period.suggested_base }),
      (batchId) =>
        toast.success(
          `Updated ${period.label} eligible pay to ${formatCurrency(period.suggested_base)}`,
          batchId === null
            ? undefined
            : {
                action: {
                  label: 'Undo',
                  onAction: () =>
                    undoBatch(batchId).then(() => {
                      refresh()
                      toast.success(`Undone — ${period.label} eligible pay is back to ${formatCurrency(period.current_base)}`)
                    }),
                },
              },
        ),
    )

  const current = loaded?.eventId === eventId ? loaded : null
  // Nothing while the first answer is on its way: a strip that appears with its chips is calmer
  // than a skeleton for a row of buttons.
  if (current === null) return null
  if ('error' in current) return <p className="hint comp-followups">{current.error}</p>
  const { paycheck, espp_periods: periods, tax_year: taxYear } = current.data
  if (paycheck === null && periods.length === 0 && taxYear === null) return null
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
    <section className="comp-followups" aria-labelledby={titleId}>
      <h3 id={titleId} className="comp-detail-title">
        Next steps for {label}
      </h3>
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
                <Link to="/paycheck">Review its withholding on Paycheck</Link>
              </p>
            ) : sameDay !== null ? (
              <BusyButton
                type="button"
                className="button"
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
