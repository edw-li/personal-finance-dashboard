import BusyButton from '../feedback/BusyButton'
import { SaveButton } from '../feedback/SaveButton'
import { SaveStatus } from '../feedback/SaveStatus'
import { revealEditor, useEscapeCancel } from '../feedback/reveal'
import { useSaveState } from '../feedback/useSaveState'
import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { updateEvent } from '../../api/comp'
import AmountInput from '../AmountInput'
import { FeedBanner } from '../shell/Feed'
import type { CompEventOut, ReviewCycle } from '../../types/api'
import { CYCLE_LABELS, CYCLES } from './reviewFormat'
import { draftFromReview, reviewUpdateBody, validateReview } from './reviewDraft'
import type { ReviewDraft } from './reviewDraft'

/** One box: a visible label tied to its control by id, and an optional hint the control is
 *  described by (aria-describedby) — said after the name, never folded into it. */
function Field({
  id,
  label,
  hint,
  wide = false,
  children,
}: {
  id: string
  label: string
  hint?: ReactNode
  wide?: boolean
  children: ReactNode
}) {
  return (
    <div className={wide ? 'comp-field comp-field-wide' : 'comp-field'}>
      <label htmlFor={id}>{label}</label>
      {children}
      {hint !== undefined && (
        <span id={`${id}-hint`} className="comp-field-hint">
          {hint}
        </span>
      )}
    </div>
  )
}

interface EditProps {
  mode: 'edit'
  review: CompEventOut
  /** After the server accepted the edit; the panel reloads and puts the caret back on the row. */
  onSaved: (reviewId: number) => void | Promise<void>
  /** Escape or Cancel: the edit is dropped. */
  onCancel: () => void
  /** The panel's row actions stand still while a save is in flight. */
  onSavingChange?: (saving: boolean) => void
}

/**
 * The comp review form, laid out in a Total Pay statement's own reading order so it copies top to
 * bottom (2026-12-06 spec §8.2): the statement's name and cycle, the base, the equity terms, the
 * statement's totals, then a note. Edit mode holds the review's own fields — a grant is edited on
 * the RSU grants card, where it is the vesting truth.
 *
 * It owns its draft: the panel keys it by the review being edited, and a reload that replaces the
 * feed does not remount it, so a half-typed edit survives a refresh (EventsPanel's rule).
 */
export default function CompReviewForm(props: EditProps) {
  const { review, onSaved, onCancel, onSavingChange } = props
  const [initial] = useState(() => draftFromReview(review))
  const [draft, setDraft] = useState<ReviewDraft>(initial)
  const [error, setError] = useState<string | null>(null)
  const saveState = useSaveState({ dirty: JSON.stringify(draft) !== JSON.stringify(initial) })
  const saving = saveState.status === 'saving'
  const formRef = useRef<HTMLFormElement>(null)
  const unitsName = useId()
  useEscapeCancel(formRef, onCancel, !saving)

  // Opening the form puts the caret in its first box and brings the form into view — the
  // panel's Edit click mounts it, so mount IS the open. A DOM call, no setState.
  useEffect(() => {
    revealEditor(formRef.current, '#comp-review-label')
  }, [])

  const set = <K extends keyof ReviewDraft>(field: K) => (value: ReviewDraft[K]) =>
    setDraft((current) => ({ ...current, [field]: value }))

  const submit = () => {
    if (saving) return
    const problem = validateReview(draft)
    if (problem !== null) {
      setError(problem.message)
      revealEditor(formRef.current, `#${problem.field}`)
      return
    }
    setError(null)
    const body = reviewUpdateBody(draft, review)
    onSavingChange?.(true)
    void saveState
      .run(() => updateEvent(review.id, body).then(() => onSaved(review.id)))
      .finally(() => onSavingChange?.(false))
  }

  const describedBy = (id: string) => `${id}-hint`

  return (
    <form
      ref={formRef}
      className="comp-review-form"
      aria-labelledby="comp-review-form-title"
      onChangeCapture={() => {
        setError(null)
        saveState.clearError()
      }}
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <h3 id="comp-review-form-title" className="comp-review-form-title">
        Edit {review.label}
      </h3>
      <fieldset>
        <legend>Statement</legend>
        <Field id="comp-review-label" label="Review name">
          <input
            id="comp-review-label"
            className="field-input comp-text"
            placeholder="e.g. FY30 Focal"
            value={draft.label}
            onChange={(e) => set('label')(e.target.value)}
          />
        </Field>
        <Field id="comp-review-cycle" label="Type">
          <select
            id="comp-review-cycle"
            className="field-input comp-text"
            value={draft.cycle}
            onChange={(e) => set('cycle')(e.target.value as ReviewCycle)}
          >
            {CYCLES.map((cycle) => (
              <option key={cycle} value={cycle}>
                {CYCLE_LABELS[cycle]}
              </option>
            ))}
          </select>
        </Field>
        <Field id="comp-review-level" label="Level">
          <input
            id="comp-review-level"
            className="field-input comp-text"
            placeholder="Optional"
            value={draft.level}
            onChange={(e) => set('level')(e.target.value)}
          />
        </Field>
      </fieldset>
      {/* The figure boxes follow the app-wide kind-by-scale rule (reviewDraft's belts): the
          Numeric(12,2) money columns are kind="money"; the share counts and the conversion
          price keep four decimals, so they wear shares/plain, which echo the text verbatim and
          refuse the 2dp "=" evaluator. */}
      <fieldset>
        <legend>Base salary</legend>
        <Field id="comp-review-current-base" label="Current base">
          <AmountInput id="comp-review-current-base" value={draft.current_base} onValueChange={set('current_base')} />
        </Field>
        <Field id="comp-review-new-base" label="New base" hint="Blank when the base did not move">
          <AmountInput
            id="comp-review-new-base"
            aria-describedby={describedBy('comp-review-new-base')}
            value={draft.new_base}
            onValueChange={set('new_base')}
          />
        </Field>
        <Field id="comp-review-effective" label="Effective">
          <input
            id="comp-review-effective"
            className="field-input"
            type="date"
            value={draft.base_effective_date}
            onChange={(e) => set('base_effective_date')(e.target.value)}
          />
        </Field>
      </fieldset>
      <fieldset>
        <legend>Equity</legend>
        <Field id="comp-review-grant-date" label="Grant date" hint="The equity effective date">
          <input
            id="comp-review-grant-date"
            className="field-input"
            type="date"
            aria-describedby={describedBy('comp-review-grant-date')}
            value={draft.grant_date}
            onChange={(e) => set('grant_date')(e.target.value)}
          />
        </Field>
        <Field id="comp-review-price" label="Conversion price" hint="The price the statement turns grant values into RSUs at">
          <AmountInput
            id="comp-review-price"
            kind="plain"
            aria-describedby={describedBy('comp-review-price')}
            value={draft.grant_price}
            onValueChange={set('grant_price')}
          />
        </Field>
        <Field id="comp-review-refresh-rsus" label="Focal RSUs" hint="The focal grant's RSUs as the statement lists them">
          <AmountInput
            id="comp-review-refresh-rsus"
            kind="shares"
            aria-describedby={describedBy('comp-review-refresh-rsus')}
            value={draft.refresh_rsus}
            onValueChange={set('refresh_rsus')}
          />
        </Field>
        <fieldset className="comp-units">
          <legend>Share units</legend>
          <label>
            <input
              type="radio"
              name={unitsName}
              checked={!draft.pre_split}
              onChange={() => set('pre_split')(false)}
            />
            Today&apos;s shares
          </label>
          <label>
            <input
              type="radio"
              name={unitsName}
              checked={draft.pre_split}
              onChange={() => set('pre_split')(true)}
            />
            Pre-split
          </label>
        </fieldset>
        {draft.pre_split && (
          <Field
            id="comp-review-split"
            label="Split factor"
            hint={`1 statement share = ${draft.split_factor.trim() || 'N'} shares today`}
          >
            <input
              id="comp-review-split"
              className="field-input"
              inputMode="numeric"
              aria-describedby={describedBy('comp-review-split')}
              value={draft.split_factor}
              onChange={(e) => set('split_factor')(e.target.value)}
            />
          </Field>
        )}
      </fieldset>
      <fieldset>
        <legend>Statement totals</legend>
        <Field id="comp-review-annual-pay" label="Annual pay">
          <AmountInput id="comp-review-annual-pay" value={draft.stated_annual_pay} onValueChange={set('stated_annual_pay')} />
        </Field>
        <Field id="comp-review-unvested-rsus" label="Total unvested RSUs">
          <AmountInput
            id="comp-review-unvested-rsus"
            kind="shares"
            value={draft.unvested_rsus}
            onValueChange={set('unvested_rsus')}
          />
        </Field>
        <Field id="comp-review-unvested-value" label="Total unvested value">
          <AmountInput id="comp-review-unvested-value" value={draft.unvested_value} onValueChange={set('unvested_value')} />
        </Field>
        <Field id="comp-review-as-of" label="As of">
          <input
            id="comp-review-as-of"
            className="field-input"
            type="date"
            value={draft.unvested_as_of}
            onChange={(e) => set('unvested_as_of')(e.target.value)}
          />
        </Field>
      </fieldset>
      <Field id="comp-review-notes" label="Review notes" wide>
        <input
          id="comp-review-notes"
          className="field-input comp-text"
          value={draft.notes}
          onChange={(e) => set('notes')(e.target.value)}
        />
      </Field>
      <div className="comp-form-actions">
        <SaveButton type="submit" className="button button-primary" state={saveState}>
          Save review
        </SaveButton>
        <SaveStatus state={saveState} />
        <FeedBanner error={error} />
        <BusyButton type="button" className="button" aria-label="Cancel the comp review edit" inert={saving} onClick={onCancel}>
          Cancel
        </BusyButton>
      </div>
    </form>
  )
}
