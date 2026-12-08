import { useEffect, useRef, useState } from 'react'
import { undoBatch } from '../../api/lifecycle'
import { fetchTaxBrackets, FILING_STATUS_LABELS, putStatusFigures } from '../../api/taxes'
import type {
  BracketCloneReviewFlags,
  FilingStatus,
  StatusFigure,
  StatusFigureKey,
  StatusFiguresUpdate,
  TaxBracketsOut,
} from '../../types/api'
import { quantize } from '../../utils/amount'
import { formatCurrency } from '../../utils/format'
import AmountInput from '../AmountInput'
import InfoHint from '../InfoHint'
import { SaveButton } from '../feedback/SaveButton'
import { SaveStatus } from '../feedback/SaveStatus'
import { useSaveState } from '../feedback/useSaveState'
import { useToast } from '../ToastProvider'
import { isEntry, toWire } from './inputUnits'
import SuggestionChip from './SuggestionChip'
import './taxes.css'

/** The boxes as a payload fills them: each stored figure verbatim, blank where none is stored. */
function textsOf(figures: StatusFigure[]): Record<string, string> {
  return Object.fromEntries(figures.map((figure) => [figure.key, figure.value ?? '']))
}

/**
 * A newer payload for this status — a clone, an Undo's re-read, the editor adopting a save's echo:
 * a box still showing what the older payload held follows the newer one, and a box the user has
 * typed into keeps its text (InputsForm's protect-typed-work rule).
 */
function follow(
  current: Record<string, string>,
  before: StatusFigure[],
  after: StatusFigure[],
): Record<string, string> {
  const was = textsOf(before)
  const next = { ...current }
  for (const figure of after) {
    if ((current[figure.key] ?? '') === (was[figure.key] ?? '')) next[figure.key] = figure.value ?? ''
  }
  return next
}

/** The one line a clone leaves beside the figures (2026-12-07 spec §10.3), while its flag stands. */
function cloneNote(flag: BracketCloneReviewFlags['figures'], status: FilingStatus): string | null {
  if (flag === 'verbatim_ok') {
    return "Deductions & credits copied from Single — separate returns use Single's figures."
  }
  if (flag === 'review') {
    return status === 'married_joint'
      ? "Deductions & credits copied from Single — check them: joint figures are normally twice Single's."
      : "Deductions & credits copied — check them against this year's published figures."
  }
  return null
}

/**
 * One status' deductions & credits (2026-12-07 filing-status spec §10.2): the three published
 * figures that move with filing status — the federal and state standard deductions and the state
 * exemption credits — stored per (year, status), at the top of each Tax tables tab and saved on
 * their own. A save is change-logged, so its toast offers Undo the way the page's other logged
 * saves do. An empty box offers last year's figure for the same status, applied only when its
 * chip is pressed. The editor owns the payload these come from and the cross-card single flight
 * (`busy` in, `onSavingChange` out); this card owns its boxes, their diff and their checks.
 */
export default function StatusFiguresCard({
  year,
  status,
  figures,
  cloneFlag = null,
  busy,
  onSavingChange,
  onDirtyChange,
  onSaved,
}: {
  year: number
  status: FilingStatus
  /** The payload's three, in STATUS_FIGURE_KEYS order: `value` is stored, `last_year` the chip. */
  figures: StatusFigure[]
  /** What the last clone into this status said about the figures it copied; null when none. */
  cloneFlag?: BracketCloneReviewFlags['figures']
  /** Another write, or a tab load, holds the editor's single flight: Save goes quiet. */
  busy: boolean
  /** This card's PUT starts (true) and settles (false) — the editor's single flight. */
  onSavingChange: (saving: boolean) => void
  /** Typed figures not saved yet: the editor folds them into the page's discard gate. */
  onDirtyChange: (dirty: boolean) => void
  /** A save's echo, or the payload re-read after its Undo. */
  onSaved: (echo: TaxBracketsOut) => void
}) {
  const toast = useToast()
  const [values, setValues] = useState(() => textsOf(figures))
  // A sentence of this card's own (its checks); the server's 422 arrives through the save state.
  const [problem, setProblem] = useState<string | null>(null)
  const saveRef = useRef<HTMLButtonElement>(null)
  // The payload these boxes were last squared with. Adjusted during render (BracketsEditor's
  // seenBrackets): a newer one moves the untouched boxes and leaves the typed ones alone.
  const [seen, setSeen] = useState(figures)
  if (figures !== seen) {
    setSeen(figures)
    setValues((current) => follow(current, seen, figures))
  }

  const label = FILING_STATUS_LABELS[status]
  const textOf = (figure: StatusFigure) => (values[figure.key] ?? '').trim()
  // InputsForm's diff: a box whose text has moved off the stored figure is a change, and an
  // untouched box is never sent — blank, it would delete a figure nobody looked at.
  const edited = figures.filter((figure) => textOf(figure) !== (figure.value ?? ''))
  const dirty = edited.length > 0
  const saveState = useSaveState({ dirty })
  const shown = problem === null ? saveState : { ...saveState, status: 'error' as const, error: problem }

  useEffect(() => {
    onDirtyChange(dirty)
  }, [dirty, onDirtyChange])
  // A card that goes — a tab switch, a remount — leaves nothing unsaved behind it.
  useEffect(() => () => onDirtyChange(false), [onDirtyChange])

  const clearProblem = () => {
    setProblem(null)
    saveState.clearError()
  }

  // The page's logged-save Undo (TaxesPage's undoAppliedInputs): revert the batch, re-read this
  // status so the boxes show what is stored again, and say so. A refresh that fails AFTER the
  // revert says the revert happened; a refused revert rejects with its own sentence, which the
  // toast provider shows. Focus comes back to this card's Save when the toast was holding it.
  const undo = async (batchId: string): Promise<boolean> => {
    const anchor = document.activeElement
    let undone = false
    try {
      await undoBatch(batchId)
      undone = true
      onSaved(await fetchTaxBrackets(year, status))
      toast.success(`Restored the ${year} ${label} deductions & credits.`)
      return true
    } catch (err) {
      if (undone) {
        throw new Error(
          `The ${year} ${label} deductions & credits were restored, but their refresh failed. Reload the year to see them.`,
        )
      }
      throw err
    } finally {
      requestAnimationFrame(() => {
        if (document.activeElement !== anchor && document.activeElement !== document.body) return
        saveRef.current?.focus({ preventScroll: true })
      })
    }
  }

  const submit = () => {
    if (busy || !dirty) return
    // The server's own checks, first, so a slip never costs a request: a number (any form the
    // box accepts, "=" arithmetic included) and never below zero; blank is a deletion. Worded
    // like the Inputs form. The money bound (10^10) is the server's: its 422 lands beside Save.
    const invalid = edited.filter((figure) => textOf(figure) !== '' && !isEntry('money', textOf(figure)))
    const negative = edited.filter(
      (figure) =>
        textOf(figure) !== '' &&
        isEntry('money', textOf(figure)) &&
        Number(quantize(toWire('money', textOf(figure)), 4)) < 0,
    )
    const problems = [
      invalid.length > 0 ? `Enter a number for: ${invalid.map((figure) => figure.label).join(', ')}` : '',
      negative.length > 0 ? `Enter zero or more for: ${negative.map((figure) => figure.label).join(', ')}` : '',
    ].filter((sentence) => sentence !== '')
    if (problems.length > 0) {
      setProblem(problems.join(' · '))
      return
    }
    setProblem(null)
    // What each box held when Save was pressed, and the wire's canonical form of it.
    const sent: Partial<Record<StatusFigureKey, string>> = {}
    const body: StatusFiguresUpdate['figures'] = {}
    for (const figure of edited) {
      sent[figure.key] = textOf(figure)
      body[figure.key] = textOf(figure) === '' ? null : toWire('money', textOf(figure))
    }
    void saveState.run(() => {
      onSavingChange(true)
      return putStatusFigures(year, { filing_status: status, figures: body })
        .then(({ data, batchId }) => {
          // The echo is the stored truth (4dp): each box that was sent shows it — unless it was
          // typed over while the request was out. The rest follow the payload the editor adopts.
          setValues((current) => {
            const next = { ...current }
            for (const figure of data.figures) {
              const text = sent[figure.key]
              if (text !== undefined && (current[figure.key] ?? '').trim() === text) {
                next[figure.key] = figure.value ?? ''
              }
            }
            return next
          })
          onSaved(data)
          // The change log's own words; no batch, no Undo (the wizard's contract).
          toast.success(
            `Changed ${year} ${label} deductions & credits`,
            batchId === null
              ? undefined
              : { action: { label: 'Undo', onAction: () => undo(batchId) } },
          )
        })
        .finally(() => onSavingChange(false))
    })
  }

  const note = cloneNote(cloneFlag, status)
  return (
    <form
      className="tax-section"
      data-entry-scope=""
      onChangeCapture={clearProblem}
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <h3 className="eyebrow">
        Deductions &amp; credits
        <InfoHint text="The three published figures that move with filing status, for this year under the status of this tab. They save on their own, apart from the tables; a cleared box unsets its figure." />
      </h3>
      {note !== null && <p className="drill-hint">{note}</p>}
      <div className="tax-input-grid">
        {figures.map((figure) => {
          const id = `status-figure-${figure.key}`
          const text = values[figure.key] ?? ''
          // Last year's figure for the same status, offered only to an EMPTY box: a stored or
          // typed value is never second-guessed, and nothing is applied without the press.
          const offer = text.trim() === '' ? figure.last_year : null
          return (
            <div key={figure.key} className="tax-input-row">
              <span className="tax-input-label">
                <label htmlFor={id} title={figure.label}>
                  {figure.label}
                </label>
              </span>
              <AmountInput
                id={id}
                className={text.trim() !== '' && !isEntry('money', text) ? 'invalid' : undefined}
                value={text}
                onValueChange={(next) => setValues((current) => ({ ...current, [figure.key]: next }))}
              />
              {/* The track is reserved whether or not the chip shows (InputsForm's rule), so a
                  chip appearing as a box is cleared never moves the box under the cursor. */}
              <span className="tax-suggestion">
                {offer !== null && (
                  <SuggestionChip
                    word="last year's"
                    figure={formatCurrency(offer)}
                    label={figure.label}
                    onApply={() => {
                      clearProblem()
                      setValues((current) => ({ ...current, [figure.key]: offer }))
                    }}
                  />
                )}
              </span>
            </div>
          )
        })}
      </div>
      <div className="bracket-actions">
        <SaveButton
          ref={saveRef}
          state={shown}
          type="submit"
          data-entry-primary=""
          className="button button-primary"
          aria-label={`Save ${label} deductions & credits`}
          aria-disabled={busy || !dirty}
        >
          Save
        </SaveButton>
        <SaveStatus state={shown} />
      </div>
    </form>
  )
}
