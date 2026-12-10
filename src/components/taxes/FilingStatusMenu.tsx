import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { describeError } from '../../api/client'
import { fetchStatusOptions, FILING_STATUS_LABELS, FILING_STATUSES } from '../../api/taxes'
import type { FilingStatus, TaxStatusOptions } from '../../types/api'
import InfoHint from '../InfoHint'
import Dialog from '../dialog/Dialog'
import { FeedBanner } from '../shell/Feed'
import BusyButton from '../feedback/BusyButton'
import './taxes.css'

/** "Alex" / "Alex’s and Sam’s": the people a sentence is about, each possessive. */
function possessive(names: string[]): string {
  return names.map((name) => `${name}’s`).join(' and ')
}

/**
 * What filing the year under `next` would mean (2026-09-23 spec §W8), in the server's terms: whose
 * inputs count on the return, the tables the engine would refuse the year without, whose
 * withholding joins or leaves the Will I owe? card, and the next year's safe harbor. An option the
 * server did not describe (its read failed) says nothing rather than guessing.
 */
function consequences(
  year: number,
  current: FilingStatus,
  next: FilingStatus,
  options: TaxStatusOptions | null,
): string[] {
  const option = options?.options.find((candidate) => candidate.status === next)
  if (option === undefined) return []
  const lines: string[] = []
  if (option.people.length > 0) {
    lines.push(`${possessive(option.people.map((person) => person.name))} inputs count on the return.`)
  }
  if (option.tables_missing.length > 0) {
    lines.push(
      `${year} has no ${option.label.replaceAll(' ', '-')} tables yet — the estimate, What-if and ` +
        'Will I owe? stay unavailable until you add or clone them in Tax tables.',
    )
  }
  // Whose withholding the card counts is the SERVER's list per status (code-quality M3) — empty
  // off the card's year — so the dialog only names the difference, with no rule of its own.
  const before = options?.options.find((candidate) => candidate.status === current)
  const counted = (people: { id: number }[] | undefined) => new Set((people ?? []).map((p) => p.id))
  const wasCounted = counted(before?.withholding_people)
  const isCounted = counted(option.withholding_people)
  const joins = (option.withholding_people ?? []).filter((person) => !wasCounted.has(person.id))
  const leaves = (before?.withholding_people ?? []).filter((person) => !isCounted.has(person.id))
  if (joins.length > 0) {
    lines.push(`${possessive(joins.map((person) => person.name))} withholding joins the Will I owe? card.`)
  }
  if (leaves.length > 0) {
    lines.push(`${possessive(leaves.map((person) => person.name))} withholding leaves the Will I owe? card.`)
  }
  lines.push(`${year + 1}’s prior-year safe harbor uses this year’s total tax.`)
  return lines
}

/**
 * The year's filing status in the scope row (2026-09-23 spec §W8): plain text with a Change… door,
 * never a toggle that PATCHes on one click. The dialog reads the server's status options when it
 * opens and names, for the status chosen, what changing to it means; "Change to …" hands the
 * choice to the page, which asks about unsaved work, PATCHes and offers the Undo.
 *
 * The dialog is the app's (2026-12-09 dialog surfaces spec §4 #17): "Filing status for {year}",
 * size m, mounted on open, held while the page saves (`busy`). Escape, × and a click outside it
 * (2026-12-09 dialog polish D33, replacing D6) ask it to close (`onClose`), asking nothing first: a
 * choice is no typed input, and closing is how one declines it. Keep closes it; so does a change that
 * went through. Every close lands the caret back on Change…. A refused change is said inside it, in the
 * page's own words (decision D22): the page's banner beside the year is under the dialog's scrim.
 */
export default function FilingStatusMenu({
  year,
  status,
  disabled,
  saving = false,
  yearError = null,
  onChange,
}: {
  year: number
  status: FilingStatus
  /** The page is loading the year or already PATCHing: the dialog can open, not confirm. */
  disabled: boolean
  saving?: boolean
  /** The page's own sentence about the year (its banner beside the year). The dialog repeats it
   *  only as the answer to a Change to … pressed in this opening (decision D22). */
  yearError?: string | null
  onChange: (next: FilingStatus, anchor: HTMLElement) => void | Promise<boolean>
}) {
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<FilingStatus>(status)
  const [options, setOptions] = useState<TaxStatusOptions | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // D22: a Change to … pressed in this opening, and the page's sentence as it stood at that press.
  // The page clears its sentence when the change's save starts and words a refusal afresh, so the
  // dialog says the page's sentence once it is no longer the one from before the press. A sentence
  // from before (a failed load, a refusal in an earlier opening) never shows here — not even after
  // a press the page never saved (a declined discard question). Cleared on every open and close.
  const [press, setPress] = useState<{ before: string | null } | null>(null)
  if (press !== null && press.before !== null && yearError !== press.before) setPress({ before: null })
  const refusal = press !== null && yearError !== press.before ? yearError : null
  const triggerRef = useRef<HTMLButtonElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const checkedRef = useRef<HTMLInputElement>(null)
  // Stale answers never land: a close, a reopen or another year makes the older read moot.
  const seqRef = useRef(0)
  // The caret was on a radio the arriving rules just disabled (review nit): the effect after the
  // answer's render moves it to the radio that is checked now, rather than leave it stranded.
  const strandedRef = useRef(false)
  // The dialog was open in an earlier commit: the fallback landing below tells a close from a first
  // render.
  const wasOpen = useRef(false)
  const nowId = useId()
  const radioName = useId()
  const warningId = useId()

  const close = () => {
    seqRef.current += 1
    setPress(null)
    setOpen(false)
  }

  const load = () => {
    const seq = ++seqRef.current
    setLoading(true)
    setError(null)
    fetchStatusOptions(year)
      .then((answer) => {
        if (seq !== seqRef.current) return
        const focused = document.activeElement
        strandedRef.current =
          focused instanceof HTMLInputElement &&
          focused.name === radioName &&
          focused.value !== status &&
          answer.options.find((option) => option.status === focused.value)?.available === false
        setOptions(answer)
        // A choice made while the rules were loading that the server now refuses (2026-12-07
        // spec §5) falls back to the year's own status: a disabled radio is never the checked one.
        setSelected((current) =>
          current !== status &&
          answer.options.find((option) => option.status === current)?.available === false
            ? status
            : current,
        )
      })
      .catch((err: unknown) => {
        if (seq === seqRef.current) setError(describeError(err, `the filing statuses for ${year}`))
      })
      .finally(() => {
        if (seq === seqRef.current) setLoading(false)
      })
  }

  const openDialog = () => {
    // Every open starts on the year's own status and re-reads the rules: a table added or cloned
    // since the last open changes what a status would mean.
    setSelected(status)
    setOptions(null)
    setPress(null)
    setOpen(true)
    load()
  }

  /** The radio checked now — the year's own status, or the choice made since. */
  const checkedRadio = () =>
    contentRef.current?.querySelector<HTMLInputElement>('input[type="radio"]:checked') ?? null

  // The caret lands on the year's own status when the dialog opens: the dialog's `initialFocus`
  // (checkedRef), once its content is mounted. It goes back on the checked radio when the rules
  // disabled the one it was on (see `load`).
  useEffect(() => {
    if (!strandedRef.current) return
    strandedRef.current = false
    checkedRadio()?.focus()
  }, [options])

  // Where the caret goes when the dialog closes (Keep, a change that went through, Escape or ×).
  // The primary landing is the provider's: the dialog's returnTo, Change…, takes it back after the
  // commit that removes the entry. This effect is the fallback for a render without the provider
  // (tests, embeds). Under the provider it focuses the same trigger in the closing commit, once the
  // dialog's cleanup has released the inert page (spec §10.1 "Early release"), so the provider
  // finds the caret already there.
  useLayoutEffect(() => {
    if (open) {
      wasOpen.current = true
      return
    }
    if (!wasOpen.current) return
    wasOpen.current = false
    triggerRef.current?.focus()
  }, [open])

  const label = FILING_STATUS_LABELS[status]
  const chosen = selected !== status
  // Which statuses the year may use (2026-12-07 spec §5), in the server's words. `available` is
  // absent before the rules load and on a payload from before the rule — and absent means
  // available, so such a dialog behaves exactly as it always did.
  const optionFor = (candidate: FilingStatus) =>
    options?.options.find((option) => option.status === candidate)
  const refused = (candidate: FilingStatus) => optionFor(candidate)?.available === false
  // The year's OWN status may be one it cannot use — stored before the marriage date was entered
  // or moved. Its radio stays enabled (the caret lands on it) and its reason is a warning line.
  const currentReason = refused(status) ? (optionFor(status)?.unavailable_reason ?? null) : null
  const lines = chosen && !refused(selected) ? consequences(year, status, selected, options) : []

  return (
    <div className="scope-bar-group filing-status-menu">
      <span id={nowId} className="filing-status-now">
        Filing status: <strong>{label}</strong>
      </span>
      <span className="filing-status-dot" aria-hidden="true">
        {' · '}
      </span>
      <button
        ref={triggerRef}
        type="button"
        className="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-describedby={nowId}
        onClick={() => (open ? close() : openDialog())}
      >
        Change…
      </button>
      <InfoHint text="Which bracket tables the engine walks for this year, and whose inputs count on its return. A year you add starts as Married filing jointly when your marriage date (Settings → Household) is on or before its Dec 31, and as Single otherwise." />
      {/* "Keep {label}" stays live while the change is on the wire, and a close made then is no change: only a
          close that finds the page's PATCH settled says "Changed" — the change's own, which commits with
          `saving` going false (2026-12-09 dialog polish spec §6.1). */}
      <Dialog
        id="taxes:filing-status"
        open={open}
        title={`Filing status for ${year}`}
        size="m"
        busy={saving}
        beat={!saving}
        returnTo={triggerRef}
        initialFocus={checkedRef}
        onClose={close}
      >
        <div ref={contentRef} className="filing-status-dialog">
          <fieldset className="filing-status-options">
            <legend className="eyebrow">How {year} is filed</legend>
            {FILING_STATUSES.map((candidate) => {
              const isCurrent = candidate === status
              // A status the year cannot use is a disabled radio with the server's reason under it
              // (2026-12-07 spec §5), tied to it for a reader by aria-describedby. Never the year's
              // own status: that one stays reachable, described by the warning line below.
              const blocked = !isCurrent && refused(candidate)
              const reason = blocked ? (optionFor(candidate)?.unavailable_reason ?? null) : null
              const reasonId = `${radioName}-${candidate}-reason`
              const describedBy =
                reason !== null ? reasonId : isCurrent && currentReason !== null ? warningId : undefined
              return (
                <Fragment key={candidate}>
                  <label className={blocked ? 'filing-status-option is-unavailable' : 'filing-status-option'}>
                    <input
                      ref={isCurrent ? checkedRef : undefined}
                      type="radio"
                      name={radioName}
                      value={candidate}
                      checked={selected === candidate}
                      disabled={blocked}
                      aria-describedby={describedBy}
                      onChange={() => setSelected(candidate)}
                    />
                    {FILING_STATUS_LABELS[candidate]}
                    {isCurrent ? ' (current)' : ''}
                  </label>
                  {reason !== null && (
                    <span id={reasonId} className="filing-status-reason">
                      {reason}
                    </span>
                  )}
                </Fragment>
              )
            })}
          </fieldset>
          {loading && <p className="drill-hint">Reading what each status means for {year}…</p>}
          <FeedBanner
            error={error}
            retry={() => {
              // The Retry leaves with its banner: the caret moves to the checked radio first, so it
              // never falls to <body> inside the dialog.
              checkedRadio()?.focus()
              load()
            }}
          />
          {/* A live region that is always there, so a reader hears what a status would mean
              the moment it is chosen (review nit) — the list inside it comes and goes — and the
              warning about the year's own status the moment the rules arrive. */}
          <div aria-live="polite">
            {currentReason !== null && (
              <p id={warningId} className="filing-status-warning">
                {currentReason}
              </p>
            )}
            {lines.length > 0 && (
              <ul className="filing-status-consequences">
                {lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
          </div>
          {/* A refused change, in the page's own words (D22) — the New tax year dialog's banner
              and place: the last thing above the foot. */}
          <FeedBanner error={refusal} />
          {/* The dialog's foot (spec §2.1): the change and its way out stay on screen however long
              the reasons and consequences run. */}
          <div className="filing-status-actions dialog-foot">
            <BusyButton
              type="button"
              className="button button-primary"
              // Not while the rules are still being read — the point of the dialog is that the
              // change is made with its consequences on screen — not while the page is busy, and
              // never onto a status the server says the year cannot use (its PATCH would 422).
              busy={saving}
              // What the dialog's exit copy says when the change closes it (2026-12-09 dialog polish spec §6.1).
              successLabel="Changed"
              inert={!chosen || loading || disabled || refused(selected)}
              onClick={(event) => {
                // From this press, a new sentence from the page is its answer (D22).
                setPress({ before: yearError })
                // Handed to the page, which asks about unsaved work and PATCHes. It answers false
                // when nothing changed (a declined question, a refusal): the dialog stays.
                const finish = (accepted: boolean | void) => {
                  if (accepted === false) return
                  close()
                }
                const result = onChange(selected, event.currentTarget)
                if (result === undefined) finish(undefined)
                else void result.then(finish)
              }}
            >
              {chosen ? `Change to ${FILING_STATUS_LABELS[selected]}` : 'Change to…'}
            </BusyButton>
            <button type="button" className="button" onClick={close}>
              Keep {label}
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  )
}
