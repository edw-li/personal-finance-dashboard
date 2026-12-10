import BusyButton from '../feedback/BusyButton'
import { SaveButton } from '../feedback/SaveButton'
import { SaveStatus } from '../feedback/SaveStatus'
import { refuseField, revealEditor } from '../feedback/reveal'
import { useSaveState } from '../feedback/useSaveState'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { Dispatch, ReactNode, RefObject, SetStateAction } from 'react'
import { flushSync } from 'react-dom'
import { ApiError, errorDetail } from '../../api/client'
import { createReview, previewReview, updateEvent } from '../../api/comp'
import AmountInput from '../AmountInput'
import Disclosure from '../Disclosure'
import { FeedBanner } from '../shell/Feed'
import type { CompEventOut, GrantKind, ReviewCreatedOut, ReviewCycle, ReviewIn, ReviewPreviewOut } from '../../types/api'
import {
  CYCLE_LABELS,
  CYCLES,
  KIND_LABELS,
  KINDS,
  PRESET_OPTIONS,
  annualPayText,
  checksWaitText,
  previewGrantText,
  previewVestText,
  unvestedCheckText,
  unvestedPartText,
} from './reviewFormat'
import type { PresetId } from './reviewFormat'
import {
  EMPTY_CREATE,
  MAX_GRANTS,
  checksWaitFor,
  createRequest,
  draftFromReview,
  grantRow,
  isUntouched,
  reviewUpdateBody,
  validateCreate,
  validateReview,
  withPreset,
} from './reviewDraft'
import type { CreateDraft, GrantRowDraft, ReviewDraft } from './reviewDraft'
import Verdict from './Verdict'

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

const describedBy = (id: string) => `${id}-hint`

type SetField = <K extends keyof ReviewDraft>(field: K) => (value: ReviewDraft[K]) => void

/**
 * The review's own boxes in a Total Pay statement's reading order (2026-12-06 spec §8.2), so the
 * form copies top to bottom: the statement's name and cycle, the base, the equity terms, then —
 * where a new review has them — its grants, the statement's totals, the live checks, and a note.
 * Both modes render this one layout; the slots are what differ.
 */
function ReviewBoxes({
  draft,
  set,
  focalRsus,
  grants,
  checks,
}: {
  draft: ReviewDraft
  set: SetField
  /** Edit only: the stored review's focal RSUs. A new review sums its grant rows instead. */
  focalRsus: boolean
  grants?: ReactNode
  checks?: ReactNode
}) {
  const unitsName = useId()
  return (
    <>
      <fieldset>
        <legend>Statement</legend>
        <Field id="comp-review-label" label="Review name">
          <input
            id="comp-review-label"
            className="field-input comp-text"
            placeholder="e.g. FY30 Focal"
            maxLength={60}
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
            maxLength={60}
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
        {focalRsus && (
          <Field id="comp-review-refresh-rsus" label="Focal RSUs" hint="The focal grant's RSUs as the statement lists them">
            <AmountInput
              id="comp-review-refresh-rsus"
              kind="shares"
              aria-describedby={describedBy('comp-review-refresh-rsus')}
              value={draft.refresh_rsus}
              onValueChange={set('refresh_rsus')}
            />
          </Field>
        )}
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
      {grants}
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
      {checks}
      <Field id="comp-review-notes" label="Review notes" wide>
        <input
          id="comp-review-notes"
          className="field-input comp-text"
          value={draft.notes}
          onChange={(e) => set('notes')(e.target.value)}
        />
      </Field>
    </>
  )
}

// ── Edit ────────────────────────────────────────────────────────────────────────────────

interface EditProps {
  mode: 'edit'
  review: CompEventOut
  /** After the server accepted the edit; the panel reloads and puts the caret back on the row. */
  onSaved: (reviewId: number) => void | Promise<void>
  /** Cancel (and the dialog's Escape and ×, through the panel): the edit is dropped. */
  onCancel: () => void
  /** The panel's row actions stand still while a save is in flight. */
  onSavingChange?: (saving: boolean) => void
  /** The form differs from the review it loaded — the dirty its save status reads — told to the panel,
   *  whose dialog asks before a reader's close throws the changes away (2026-12-09 dialog polish §4.2,
   *  D34). False again once the form is gone. */
  onDirtyChange?: (dirty: boolean) => void
  /** The form element, for the panel (2026-12-09 dialog surfaces spec D16): a handler that ends the
   *  form by moving the caret to the page blurs the box inside it first. The form's own ref otherwise. */
  formRef?: RefObject<HTMLFormElement | null>
}

/**
 * A stored review's own fields — a grant is edited on the RSU grants card, where it is the
 * vesting truth. It owns its draft: the panel keys it by the review being edited, and a reload
 * that replaces the feed does not remount it, so a half-typed edit survives a refresh.
 */
function EditReviewForm({ review, onSaved, onCancel, onSavingChange, onDirtyChange, formRef: panelRef }: EditProps) {
  const [initial] = useState(() => draftFromReview(review))
  const [draft, setDraft] = useState<ReviewDraft>(initial)
  const [error, setError] = useState<string | null>(null)
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial)
  const saveState = useSaveState({ dirty })
  // Told in the commit that changes it, so the dialog's question never lags the fields (D34).
  useLayoutEffect(() => {
    onDirtyChange?.(dirty)
    return () => onDirtyChange?.(false)
  }, [dirty, onDirtyChange])
  const saving = saveState.status === 'saving'
  const ownRef = useRef<HTMLFormElement>(null)
  const formRef = panelRef ?? ownRef
  // Escape is the dialog's around it (2026-12-09 dialog surfaces spec §3.3): the provider's is the only
  // one, held while the save is in flight, and it ends the edit through the panel's own Cancel.

  // Opening the form puts the caret in its first box and brings the form into view — its dialog
  // mounts it once the dialog is up, so mount IS the open. A DOM call, no setState. (formRef is a
  // ref object either way — the panel's or the form's own — so the effect still runs once.)
  useEffect(() => {
    revealEditor(formRef.current, '#comp-review-label')
  }, [formRef])

  const set: SetField = (field) => (value) => setDraft((current) => ({ ...current, [field]: value }))

  const submit = () => {
    if (saving) return
    const problem = validateReview(draft)
    if (problem !== null) {
      setError(problem.message)
      refuseField(formRef.current, `#${problem.field}`)
      return
    }
    setError(null)
    const body = reviewUpdateBody(draft, review)
    onSavingChange?.(true)
    void saveState
      .run(() => updateEvent(review.id, body).then(() => onSaved(review.id)))
      .finally(() => onSavingChange?.(false))
  }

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
      <ReviewBoxes draft={draft} set={set} focalRsus />
      {/* The form's last child: in its dialog the sticky foot (dialog.css's .dialog-foot), so Save and
          its status stay on screen however long the form. */}
      <div className="comp-form-actions dialog-foot">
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

// ── Create: the live checks ─────────────────────────────────────────────────────────────

/** How long typing has to pause before the checks run (spec §8.2). */
export const PREVIEW_DELAY_MS = 400

/** One answer from the preview, tagged with the request it answers — a later keystroke makes it
 *  stale, and the form shows it only as "the last checks" until the next one lands. */
type PreviewResult =
  | { key: string; kind: 'ready'; out: ReviewPreviewOut; body: ReviewIn; rows: number[] }
  /** The router refused the body (a 422): its own sentence, which blocks the save too. */
  | { key: string; kind: 'refused'; detail: string }
  /** No answer at all (offline, a 5xx): said, but never in the user's way — checks are advice. */
  | { key: string; kind: 'failed'; detail: string }

/**
 * The live checks: the debounced, last-request-wins preview of what Save would store. `key` is
 * the request itself, serialized — the body and the rows it came from — so the effect restarts
 * exactly when what would be sent changes, and never on a re-render that changed nothing.
 *
 * Every keystroke aborts the request before it (spec §8.2): the answer that lands is the answer
 * to what is on screen. previewReview honours the signal at its boundary, and the guard below
 * repeats it for an answer that settles after its abort.
 */
function usePreview(key: string | null): { result: PreviewResult | null; checking: boolean } {
  const [result, setResult] = useState<PreviewResult | null>(null)
  useEffect(() => {
    if (key === null) return
    const { body, rows } = JSON.parse(key) as { body: ReviewIn; rows: number[] }
    const controller = new AbortController()
    const timer = setTimeout(() => {
      previewReview(body, controller.signal).then(
        (out) => {
          if (!controller.signal.aborted) setResult({ key, kind: 'ready', out, body, rows })
        },
        (err: unknown) => {
          if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return
          const detail = errorDetail(err)
          setResult(err instanceof ApiError && err.status === 422 ? { key, kind: 'refused', detail } : { key, kind: 'failed', detail })
        },
      )
    }, PREVIEW_DELAY_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [key])
  return { result, checking: key !== null && result?.key !== key }
}

/** What would block the save, as a list the Checks box reads out. */
function Problems({ items }: { items: readonly string[] }) {
  return (
    <div className="comp-problems">
      <p className="comp-problems-title">Save waits until this is fixed:</p>
      <ul className="comp-detail-list">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  )
}

/** The Checks box's answer: each grant's RSUs against the statement's math, the annual pay, the
 *  unvested total and its breakdown, and anything that would block the save — in words, and in
 *  the STATEMENT's units throughout: the form is copied from the document, so a pre-split one's
 *  checks answer in the counts just typed (the preview's are today's, divided by the split). */
function CheckLines({ result }: { result: PreviewResult }) {
  if (result.kind === 'refused') return <Problems items={[result.detail]} />
  if (result.kind === 'failed') return <p className="hint">Couldn&apos;t check — {result.detail}</p>
  const { out, body } = result
  const split = body.split_factor ?? 1
  const unvested = out.unvested_check
  return (
    <>
      {out.grants.length > 0 && (
        <ul className="comp-detail-list comp-check-lines">
          {out.grants.map((grant, index) => (
            <li key={index}>
              {grant.shares_status !== null && <Verdict ok={grant.shares_status === 'match'} />}
              {previewGrantText(grant, split)}
              <span className="sub">{previewVestText(grant)}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="comp-detail-line">
        {out.review.annual_pay_status !== null && <Verdict ok={out.review.annual_pay_status === 'match'} />}
        Annual pay: {annualPayText(out.review.annual_pay, out.review.annual_pay_status, body.stated_annual_pay)}
      </p>
      {unvested !== null && (
        <>
          <p className="comp-detail-line">
            {unvested.status !== 'incomplete' && <Verdict ok={unvested.status === 'match'} />}
            {/* The statement's figure as typed: "statement 121 sh", not the server's 1,210. */}
            {unvestedCheckText(unvested, split, body.unvested_rsus ?? null)}
          </p>
          {unvested.by_grant.length > 0 && (
            <Disclosure summary="By grant">
              <ul className="comp-detail-list">
                {unvested.by_grant.map((part) => (
                  <li key={part.grant_id}>{unvestedPartText(part, split)}</li>
                ))}
              </ul>
            </Disclosure>
          )}
        </>
      )}
      {out.problems.length > 0 && <Problems items={out.problems} />}
    </>
  )
}

// ── Create: the grant rows ──────────────────────────────────────────────────────────────

/** One grant the statement lists: its name and kind, the RSUs and target value as printed, how
 *  it vests, its first vest (the server's suggestion until the user types one) and the broker's
 *  award ID once it exists. Ids carry the row's position — the guide and the caret name boxes
 *  by them. */
function GrantRow({
  row,
  index,
  suggestion,
  onChange,
  onRemove,
}: {
  row: GrantRowDraft
  index: number
  /** The preview's suggested first vest for this row, once a check has run. */
  suggestion: string | null
  onChange: (patch: Partial<GrantRowDraft>) => void
  onRemove: (() => void) | null
}) {
  const id = (box: string) => `comp-review-grant-${box}-${index}`
  const suggested = row.first_vest === '' && suggestion !== null
  return (
    <fieldset className="comp-grant-row">
      <legend>Grant {index + 1}</legend>
      <Field id={id('label')} label="Grant name">
        <input
          id={id('label')}
          className="field-input comp-text"
          maxLength={60}
          value={row.label}
          onChange={(e) => onChange({ label: e.target.value })}
        />
      </Field>
      <Field id={id('kind')} label="Kind">
        <select
          id={id('kind')}
          className="field-input comp-text"
          value={row.kind}
          onChange={(e) => onChange({ kind: e.target.value as GrantKind })}
        >
          {KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {KIND_LABELS[kind]}
            </option>
          ))}
        </select>
      </Field>
      <Field id={id('rsus')} label="RSUs">
        <AmountInput id={id('rsus')} kind="shares" value={row.rsus} onValueChange={(rsus) => onChange({ rsus })} />
      </Field>
      <Field id={id('value')} label="Target value">
        <AmountInput id={id('value')} value={row.target_value} onValueChange={(target_value) => onChange({ target_value })} />
      </Field>
      {/* The kind implies no schedule (spec §2.2): a special keeps the shape it has, and its row
          says where the real one is printed. */}
      <Field id={id('vesting')} label="Vesting" hint={row.kind === 'special' ? "Check the statement's vesting line" : undefined}>
        <select
          id={id('vesting')}
          className="field-input comp-text"
          aria-describedby={row.kind === 'special' ? describedBy(id('vesting')) : undefined}
          value={row.preset}
          onChange={(e) => onChange(withPreset(row, e.target.value as PresetId))}
        >
          {PRESET_OPTIONS.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.label}
            </option>
          ))}
        </select>
      </Field>
      {row.preset === 'custom' && (
        <>
          <Field id={id('cliff')} label="Cliff %" hint="The first vest's share">
            <AmountInput
              id={id('cliff')}
              kind="percent"
              aria-describedby={describedBy(id('cliff'))}
              value={row.cliff}
              onValueChange={(cliff) => onChange({ cliff })}
            />
          </Field>
          <Field id={id('step')} label="Step %" hint="Each later quarter's share">
            <AmountInput
              id={id('step')}
              kind="percent"
              aria-describedby={describedBy(id('step'))}
              value={row.step}
              onValueChange={(step) => onChange({ step })}
            />
          </Field>
        </>
      )}
      {/* Blank means "take the suggestion": the box shows it, marked, and the body sends null so
          the server suggests at save from the same inputs. A typed date is the user's and is
          sent; clearing the box hands the date back to the suggestion. */}
      <Field id={id('first-vest')} label="First vest" hint={suggested ? '(suggested)' : undefined}>
        <input
          id={id('first-vest')}
          className="field-input"
          type="date"
          aria-describedby={suggested ? describedBy(id('first-vest')) : undefined}
          value={row.first_vest || (suggestion ?? '')}
          onChange={(e) => onChange({ first_vest: e.target.value })}
        />
      </Field>
      <Field id={id('award')} label="Award ID" hint="Add it when it appears at your broker">
        <input
          id={id('award')}
          className="field-input comp-text"
          maxLength={40}
          aria-describedby={describedBy(id('award'))}
          value={row.award_id}
          onChange={(e) => onChange({ award_id: e.target.value })}
        />
      </Field>
      {onRemove !== null && (
        <div className="comp-grant-actions">
          <button type="button" className="button" aria-label={`Remove grant ${index + 1}`} onClick={onRemove}>
            Remove
          </button>
        </div>
      )}
    </fieldset>
  )
}

// ── Create ──────────────────────────────────────────────────────────────────────────────

interface CreateProps {
  mode: 'create'
  /** The panel's draft. It outlives the form — closing keeps what was typed — so the form
   *  writes through this rather than owning a copy. */
  draft: CreateDraft
  onDraftChange: Dispatch<SetStateAction<CreateDraft>>
  /** The server stored the review and its grants in one batch — the batch is the Undo. */
  onCreated: (created: ReviewCreatedOut, batchId: string | null) => void | Promise<void>
  /** Cancel (and the dialog's Escape and ×, through the panel): the form closes; the draft stays the
   *  panel's. */
  onCancel: () => void
  onSavingChange?: (saving: boolean) => void
  /** The form element, for the panel (D16), as the edit form's. */
  formRef?: RefObject<HTMLFormElement | null>
}

/**
 * A new review, recorded from its statement in one step (spec §5.2, §8.2): the review, its grants
 * and the statement's totals, checked live against the statement's own arithmetic before a single
 * row is written, then saved as one undoable batch.
 */
function CreateReviewForm({ draft, onDraftChange, onCreated, onCancel, onSavingChange, formRef: panelRef }: CreateProps) {
  const [error, setError] = useState<string | null>(null)
  const saveState = useSaveState({ dirty: !isUntouched(draft) })
  const saving = saveState.status === 'saving'
  const ownRef = useRef<HTMLFormElement>(null)
  const formRef = panelRef ?? ownRef
  const addRef = useRef<HTMLButtonElement>(null)
  const saveRef = useRef<HTMLButtonElement>(null)
  // Escape is the dialog's around it, as the edit form's: held while the save is in flight.

  useEffect(() => {
    revealEditor(formRef.current, '#comp-review-label')
  }, [formRef])

  // Every write goes through the panel's setter as an UPDATER: an AmountInput's blur commit can
  // land in the same tick as another change, and a spread of this render's `draft` would drop
  // one of the two.
  const set: SetField = (field) => (value) =>
    onDraftChange((current) => ({ ...current, review: { ...current.review, [field]: value } }))
  const setRow = (key: number) => (patch: Partial<GrantRowDraft>) =>
    onDraftChange((current) => ({
      ...current,
      grants: current.grants.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    }))
  const addRow = () => {
    // Flushed, so the new row's first box exists to take the caret.
    flushSync(() =>
      onDraftChange((current) => ({
        ...current,
        grants: [...current.grants, grantRow(Math.max(...current.grants.map((row) => row.key)) + 1)],
      })),
    )
    revealEditor(formRef.current, `#comp-review-grant-label-${draft.grants.length}`)
  }
  const removeRow = (key: number) => {
    // Flushed too: at the ten-row cap the Add button only renders once a row has gone, and the
    // caret must land on it rather than fall to <body> with the Remove button that held it.
    flushSync(() =>
      onDraftChange((current) => ({ ...current, grants: current.grants.filter((row) => row.key !== key) })),
    )
    addRef.current?.focus()
  }
  const discard = () => {
    onDraftChange(EMPTY_CREATE)
    setError(null)
    saveState.clearError()
    revealEditor(formRef.current, '#comp-review-label')
  }

  const waitsFor = checksWaitFor(draft)
  const key = waitsFor.length === 0 ? JSON.stringify(createRequest(draft)) : null
  const { result, checking } = usePreview(key)
  // Only the answer to what is on screen can block: a stale one is about text already changed,
  // and the server's own 409 stands behind a save that beats its check.
  const blocked =
    result !== null &&
    result.key === key &&
    (result.kind === 'refused' || (result.kind === 'ready' && result.out.problems.length > 0))
  // An answer about text since changed: it stays on screen while the new text is checked, dimmed
  // and marked busy — read as the last answer, not as the answer to what the boxes now say.
  const stale = waitsFor.length === 0 && result !== null && result.key !== key
  const suggestionFor = (rowKey: number): string | null => {
    if (result?.kind !== 'ready') return null
    const index = result.rows.indexOf(rowKey)
    return index === -1 ? null : (result.out.grants[index]?.suggested_first_vest_date ?? null)
  }

  const submit = () => {
    if (saving) return
    const problem = validateCreate(draft)
    if (problem !== null) {
      setError(problem.message)
      refuseField(formRef.current, `#${problem.field}`)
      return
    }
    // The quiet Save swallows a press (explainBlocked answers it); this is the belt.
    if (blocked) {
      explainBlocked()
      return
    }
    setError(null)
    const { body } = createRequest(draft)
    onSavingChange?.(true)
    void saveState
      .run(() => createReview(body).then(({ data, batchId }) => onCreated(data, batchId)))
      .finally(() => onSavingChange?.(false))
  }

  /** A press on a Save the checks are holding: the quiet button swallows the click, so the
   *  reason is said here, never in silence — the banner beside Save names it, and the caret moves
   *  to the Checks box (scrolled into view), where a screen reader reads what to fix. */
  const explainBlocked = () => {
    setError('Fix what the checks list first')
    document.getElementById('comp-review-checks')?.focus()
  }

  const grants = (
    <fieldset className="comp-grants">
      <legend>Grants</legend>
      {draft.grants.map((row, index) => (
        <GrantRow
          key={row.key}
          row={row}
          index={index}
          suggestion={suggestionFor(row.key)}
          onChange={setRow(row.key)}
          onRemove={index === 0 ? null : () => removeRow(row.key)}
        />
      ))}
      {draft.grants.length < MAX_GRANTS && (
        <div className="comp-grant-actions">
          <button ref={addRef} type="button" className="button" aria-label="Add grant to this review" onClick={addRow}>
            Add grant
          </button>
        </div>
      )}
    </fieldset>
  )

  // "Checking…" sits outside the announced region: a screen reader hears the checks when they
  // land, not a status word on every pause in typing.
  const checks = (
    <section className="comp-checks-box" aria-labelledby="comp-review-checks-title">
      <h4 id="comp-review-checks-title" className="comp-detail-title">
        Checks
      </h4>
      {waitsFor.length > 0 ? (
        <p className="hint">{checksWaitText(waitsFor)}</p>
      ) : (
        checking && <p className="hint comp-checking">Checking…</p>
      )}
      {/* Focusable by script only: a blocked Save hands the caret here (explainBlocked). */}
      <div
        id="comp-review-checks"
        className={`comp-checks loading-dim${stale ? ' is-loading' : ''}`}
        aria-live="polite"
        aria-busy={stale || undefined}
        tabIndex={-1}
      >
        {waitsFor.length === 0 && result !== null && <CheckLines result={result} />}
      </div>
    </section>
  )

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
        Record a comp review
      </h3>
      <ReviewBoxes draft={draft.review} set={set} focalRsus={false} grants={grants} checks={checks} />
      {/* The dialog's sticky foot, as the edit form's. */}
      <div
        className="comp-form-actions dialog-foot"
        // The capture phase sees a press the quiet Save then swallows — a click, or the Enter a
        // box's implicit submission turns into one — so it can still be answered.
        onClickCapture={(event) => {
          if (blocked && !saving && saveRef.current?.contains(event.target as Node)) explainBlocked()
        }}
      >
        <SaveButton
          ref={saveRef}
          type="submit"
          className="button button-primary"
          state={saveState}
          aria-disabled={blocked ? true : undefined}
          title={blocked ? 'Fix what the checks list first' : undefined}
        >
          Save review
        </SaveButton>
        <SaveStatus state={saveState} />
        <FeedBanner error={error} />
        <BusyButton type="button" className="button" aria-label="Cancel the new comp review" inert={saving} onClick={onCancel}>
          Cancel
        </BusyButton>
        {!isUntouched(draft) && (
          <BusyButton type="button" className="button" inert={saving} onClick={discard}>
            Discard draft
          </BusyButton>
        )}
      </div>
    </form>
  )
}

/**
 * The comp review form, laid out in a Total Pay statement's own reading order so it copies top to
 * bottom (2026-12-06 spec §8.2). Create records a new review with its grants and live checks;
 * edit changes a stored review's own fields.
 */
export default function CompReviewForm(props: EditProps | CreateProps) {
  return props.mode === 'edit' ? <EditReviewForm {...props} /> : <CreateReviewForm {...props} />
}
