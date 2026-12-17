import Dialog from '../dialog/Dialog'
import BusyButton from '../feedback/BusyButton'
import { blurActiveInside } from '../feedback/reveal'
import { useDeleteWithUndo } from '../feedback/useDeleteWithUndo'
import { useLatest } from '../reorder/useLatest'
import { useRecordFeedback } from '../portfolio/useRecordFeedback'
import { Fragment, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { deleteEvent } from '../../api/comp'
import { undoBatch } from '../../api/lifecycle'
import InfoHint from '../InfoHint'
import RowActions from '../RowActions'
import { useToast } from '../ToastProvider'
import Segmented from '../shell/Segmented'
import { useScrollEdges } from '../useScrollEdges'
import type { CompEventOut, ReviewCreatedOut, RsuGrantOut } from '../../types/api'
import { formatCurrencyWhole, formatDate, formatPct, formatShares } from '../../utils/format'
import CompReviewForm from './CompReviewForm'
import { EMPTY_CREATE, isUntouched } from './reviewDraft'
import type { CreateDraft } from './reviewDraft'
import ReviewFollowUps from './ReviewFollowUps'
import Verdict from './Verdict'
import {
  KIND_LABELS,
  annualPayText,
  cycleBadge,
  preSplitNote,
  reviewCheckSummary,
  savedRsuCheckText,
  sortReviews,
  unvestedCheckText,
  unvestedPartText,
} from './reviewFormat'

// The card's title hint: its own two sentences, then the rules paragraph's others, moved here
// verbatim (2026-12-08 manage tabs redesign spec §1.5) — AFTER, so the button's name, read off its
// first four words (hintLabel), stays the same.
const REVIEWS_HINT =
  "One row per review statement: the base move, the new equity, the statement's annual pay and unvested total, and whether each agrees with your grants. Entered shows the statement's figures, Computed the server's checks and deltas, All both. The checks compare the statement's own arithmetic with your grants: RSUs from each grant's value and the conversion price, annual pay from the new base and the focal grant, and the unvested total from the schedule on the statement's date. Open a row for its grants."

// ── Columns ─────────────────────────────────────────────────────────────────────────────

type ColumnSet = 'entered' | 'computed' | 'all'

const COLUMN_SETS = [
  { value: 'entered', label: 'Entered' },
  { value: 'computed', label: 'Computed' },
  { value: 'all', label: 'All' },
] as const

/** What a column may read besides its own review: the grants feed, for the special suffix. */
interface RowContext {
  hasSpecial: boolean
}

/**
 * One column of the reviews table. `kind` is what the column-set toggle filters on (2026-09-13
 * polish spec §7, kept from the focal-history table): what the STATEMENT says against what the
 * server computed from it. The review's name and the action cell are not in this list — they
 * frame every set, sticky at either edge.
 */
interface ReviewColumn {
  key: string
  label: string
  kind: 'entered' | 'computed'
  numeric: boolean
  render: (review: CompEventOut, context: RowContext) => ReactNode
  title?: (review: CompEventOut) => string | undefined
}

/** The stated unvested total as the statement gives it, in today's shares: the statement's
 *  count times its split factor, then the value and the date it is as of. */
function statedUnvested(review: CompEventOut): string {
  const parts: string[] = []
  // Number() is display-only: the server holds the 4dp count, and the product is only printed.
  if (review.unvested_rsus !== null) {
    parts.push(`${formatShares(Number(review.unvested_rsus) * review.split_factor)} sh`)
  }
  if (review.unvested_value !== null) parts.push(formatCurrencyWhole(review.unvested_value))
  if (review.unvested_as_of !== null) parts.push(`as of ${formatDate(review.unvested_as_of)}`)
  return parts.length > 0 ? parts.join(' · ') : '—'
}

const REVIEW_COLUMNS: readonly ReviewColumn[] = [
  {
    key: 'effective',
    label: 'Effective',
    kind: 'entered',
    numeric: false,
    render: (r) => formatDate(r.base_effective_date),
  },
  {
    key: 'base',
    label: 'Base',
    kind: 'entered',
    numeric: true,
    render: (r) =>
      r.new_base === null ? (
        formatCurrencyWhole(r.current_base)
      ) : (
        <>
          {`${formatCurrencyWhole(r.current_base)} → ${formatCurrencyWhole(r.new_base)}`}
          {r.base_delta_pct !== null && <span className="sub"> {formatPct(r.base_delta_pct)}</span>}
        </>
      ),
  },
  {
    key: 'new_equity',
    label: 'New equity',
    kind: 'computed',
    numeric: true,
    render: (r, { hasSpecial }) => (
      <>
        {formatCurrencyWhole(r.equity_delta)}
        {hasSpecial && <span className="sub"> incl. special</span>}
      </>
    ),
  },
  {
    key: 'annual_pay',
    label: 'Annual pay',
    kind: 'computed',
    numeric: false,
    render: (r) => (
      <>
        {r.annual_pay_status !== null && <Verdict ok={r.annual_pay_status === 'match'} />}
        {annualPayText(r.annual_pay, r.annual_pay_status, r.stated_annual_pay)}
      </>
    ),
  },
  {
    key: 'unvested',
    label: 'Unvested (stated)',
    kind: 'entered',
    numeric: false,
    render: statedUnvested,
  },
  {
    key: 'check',
    label: 'Check',
    kind: 'computed',
    numeric: false,
    render: (r) => {
      const { tone, text } = reviewCheckSummary(r)
      return <span className={`comp-check comp-check-${tone}`}>{text}</span>
    },
  },
  // A long note ellipsises inside its own 12rem cell (CompPage.css, 2026-12-08 manage tabs redesign
  // spec §3.2), so the hover title carries all of it — `undefined`, never null, or React would
  // render a literal title="null" on every unnoted row.
  {
    key: 'notes',
    label: 'Notes',
    kind: 'entered',
    numeric: false,
    render: (r) => r.notes ?? '—',
    title: (r) => r.notes ?? undefined,
  },
]

// ── Expansion ───────────────────────────────────────────────────────────────────────────

/**
 * What a row opens onto: the grants the review made, each with its RSU check, and the stated
 * unvested total's breakdown by grant. The grants come from the schedule feed (the page's other
 * payload), matched by the review's grant_ids — the checks themselves are the review's own.
 *
 * The checks quote the statement, so they speak its units — the statement form's: a pre-split
 * review's counts are divided back by its split ("Statement math says 406 RSUs", as the document
 * printed it, never the 4,060 the server compared), under a note that says so. The grants
 * themselves stay in today's units, as the grants card lists them, and a grant's check says its
 * count both ways ("holds 400 (4,000 today)"). The row's Check cell sizes a gap the same way.
 */
function ReviewDetail({ review, grants }: { review: CompEventOut; grants: RsuGrantOut[] | null }) {
  const linked = grants === null ? null : grants.filter((g) => review.grant_ids.includes(g.id))
  const checkOf = (grantId: number) => review.rsu_checks.find((c) => c.grant_id === grantId)
  const unvested = review.unvested_check
  const split = review.split_factor
  return (
    <div className="comp-review-detail-body">
      {split > 1 && <p className="hint comp-review-units">{preSplitNote(split)}</p>}
      <div>
        <h3 className="comp-detail-title">Grants</h3>
        {linked === null ? (
          <p className="hint">The grants are still loading.</p>
        ) : linked.length === 0 ? (
          <p className="hint">No grant is linked to this review.</p>
        ) : (
          <ul className="comp-detail-list">
            {linked.map((grant) => {
              const check = checkOf(grant.id)
              return (
                <li key={grant.id}>
                  <span>
                    <strong>{grant.label}</strong>
                    {` · ${KIND_LABELS[grant.kind]} · ${formatShares(grant.shares)} sh · ${formatCurrencyWhole(grant.value_at_grant)} · `}
                    {grant.award_id === null ? (
                      <span className="badge">Award ID missing</span>
                    ) : (
                      `Award ${grant.award_id}`
                    )}
                  </span>
                  {check !== undefined && (
                    <span className="sub">
                      <Verdict ok={check.status === 'match'} />
                      {savedRsuCheckText(check, split)}
                    </span>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>
      <div>
        <h3 className="comp-detail-title">Unvested on the statement&apos;s date</h3>
        {unvested === null ? (
          <p className="hint">
            State the total unvested RSUs and their as-of date to check them against your grants.
          </p>
        ) : (
          <>
            <p className="comp-detail-line">
              {unvested.status !== 'incomplete' && <Verdict ok={unvested.status === 'match'} />}
              {unvestedCheckText(unvested, split, review.unvested_rsus)}
            </p>
            {unvested.by_grant.length > 0 && (
              <ul className="comp-detail-list">
                {unvested.by_grant.map((part) => (
                  <li key={part.grant_id}>{unvestedPartText(part, split)}</li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  )
}

// ── Panel ───────────────────────────────────────────────────────────────────────────────

/**
 * The comp reviews card (2026-12-06 spec §8.1, replacing "Focal history"): one row per review
 * statement, its checks against the grants, and the forms that record and edit one — each in its
 * own dialog (2026-12-09 dialog surfaces spec §4 #3). The page hands it replaced feeds rather than
 * remounting it, so an open form survives a reload.
 */
export default function CompReviewsPanel({
  events,
  grants,
  onChanged,
}: {
  events: CompEventOut[]
  /** The schedule feed's grants — null while that feed has not arrived. */
  grants: RsuGrantOut[] | null
  /** Reloads both feeds: a review write moves the schedule's seeds and drift notes too. */
  onChanged: () => void | Promise<void>
}) {
  const reviews = useMemo(() => sortReviews(events), [events])
  const [editingId, setEditingId] = useState<number | null>(null)
  const [expandedId, setExpandedId] = useState<number | null>(null)
  const [creating, setCreating] = useState(false)
  // The statement form's draft lives HERE, not in the form: closing its dialog (Cancel, Escape or the
  // dialog's ×) keeps what was typed — the focal-history form never threw a half-typed row away
  // either. Only a save or Discard draft spends it. The trigger and a row's Edit, which once closed
  // the form too, are inert under the dialog.
  const [createDraft, setCreateDraft] = useState<CreateDraft>(EMPTY_CREATE)
  const draftKept = !creating && !isUntouched(createDraft)
  const addRef = useRef<HTMLButtonElement>(null)
  // Each open form's element (2026-12-09 dialog surfaces spec D16): a handler that ends a form by
  // moving the caret to the page blurs the box inside it first. Under the dialog the page is inert,
  // and that focus() alone would neither blur nor commit the box it leaves.
  const createFormRef = useRef<HTMLFormElement>(null)
  const editFormRef = useRef<HTMLFormElement>(null)
  const toast = useToast()
  // Whose next steps the strip under the table offers: the review just saved or edited, else the
  // newest (spec §8.1). An id, not a row: the row it names is looked up in every new feed.
  const [followUpId, setFollowUpId] = useState<number | null>(null)
  // Single-flight across the panel (SecuritiesPanel's busy flag): a delete in flight, or a
  // form's save — a row's Edit must not swap the form out from under its own request.
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  // Rows only: each form owns its own draft and save state, so the feedback hook is here for
  // the row a save reveals after the list reloads, and the caret's way back to a row.
  const feedback = useRecordFeedback(null, reviews, 'data-comp-review-id')
  const current = useLatest({ onChanged, editingId })
  const deleteWithUndo = useDeleteWithUndo()
  // Which half of the table is showing (2026-09-13 polish spec §7). Entered by default: the
  // statement's columns plus Notes — a long note ellipsised in its own 12rem cell (CompPage.css) —
  // fit a 1440 viewport with no horizontal scroll, so the actions stay in view. A view choice, not a
  // preference — not persisted.
  const [columnSet, setColumnSet] = useState<ColumnSet>('entered')
  const visibleColumns = REVIEW_COLUMNS.filter((column) => columnSet === 'all' || column.kind === columnSet)
  // The scroller's edge cue (data-scroll-more) — the shared hook; null while no table renders.
  const scrollRef = useRef<HTMLDivElement>(null)
  useScrollEdges(scrollRef)
  const locked = busy || saving

  const specialIds = useMemo(
    () => new Set((grants ?? []).filter((g) => g.kind === 'special').map((g) => g.id)),
    [grants],
  )

  // The review being edited, looked up in the current feed — a reload that replaces the array
  // keeps answering for the same id, and a review deleted under the form closes it.
  const editing = editingId === null ? undefined : reviews.find((r) => r.id === editingId)
  // The edit dialog's form outlives its edit by the dialog's exit: the dialog's closing copy is taken
  // from what it holds, so its children are never cut off by the edit ending. The review last edited,
  // kept until the next edit (React's adjust-state-while-rendering idiom); the dialog mounts it only
  // while it is open or leaving.
  const [lastEdited, setLastEdited] = useState<CompEventOut | undefined>(undefined)
  if (editing !== undefined && editing !== lastEdited) setLastEdited(editing)
  // The edit form's own dirty, reported up: its dialog asks before a reader's close throws the changed
  // fields away (2026-12-09 dialog polish §4.2, D34). The statement form never asks — its draft is kept.
  const [editDirty, setEditDirty] = useState(false)
  // A followed review that was deleted hands the strip back to the newest.
  const followed = reviews.find((r) => r.id === followUpId) ?? reviews[reviews.length - 1]

  const startEdit = (review: CompEventOut) => {
    if (locked) return
    // One form at a time: two open forms on one card are two Saves the eye cannot tell apart.
    setCreating(false)
    setEditingId(review.id)
  }

  const closeEdit = () => {
    if (saving) return
    feedback.focusRow(editingId)
    setEditingId(null)
  }

  const closeCreate = () => {
    if (saving) return
    // The caret goes back to the button that opened the form, and goes FIRST: a money box's blur
    // commits into the kept draft while the form is still there to commit it. Under the dialog the
    // page is inert and the focus() below moves nothing, so the box is blurred first (D16), and the
    // dialog hands the caret to the button once it has closed (its returnTo).
    blurActiveInside(createFormRef)
    addRef.current?.focus()
    setCreating(false)
  }

  const createSaved = (created: ReviewCreatedOut, batchId: string | null) => {
    const { label } = created.event
    const n = created.grants.length
    // Focus out of the form BEFORE the draft is cleared: the focused box's blur commit is queued
    // ahead of the reset, so it lands in the draft being spent rather than the next one. The blur
    // itself first (D16): under the dialog the focus() below moves nothing, and the dialog hands the
    // caret to the button once it has closed (its returnTo).
    blurActiveInside(createFormRef)
    addRef.current?.focus({ preventScroll: true })
    setCreateDraft(EMPTY_CREATE)
    setCreating(false)
    // Once the reloaded list has the row: reveal it, flash it, caret on its Edit.
    feedback.saved(null, created.event.id, true)
    setFollowUpId(created.event.id)
    const gone = n === 0 ? 'is gone' : n === 1 ? 'and its grant are gone' : `and its ${n} grants are gone`
    toast.success(
      `Saved ${label} — ${n} ${n === 1 ? 'grant' : 'grants'}`,
      // One batch holds the review and every grant (spec §5.2), so one Undo takes them all. A null
      // batch means nothing was recorded, and there is nothing to undo.
      batchId === null
        ? undefined
        : {
            action: {
              label: 'Undo',
              onAction: () =>
                undoBatch(batchId).then(async () => {
                  await current.current.onChanged()
                  addRef.current?.focus()
                  toast.success(`Undone — the comp review "${label}" ${gone}`)
                }),
            },
          },
    )
    return current.current.onChanged()
  }

  const editSaved = (reviewId: number) => {
    // Focus before closing: an AmountInput blur must commit into the form it belongs to. The blur
    // itself first (D16): under the dialog the row's Edit takes the caret once the dialog has closed.
    blurActiveInside(editFormRef)
    feedback.focusRow(reviewId)
    feedback.saved(null, reviewId, true)
    setEditingId(null)
    setFollowUpId(reviewId)
    return current.current.onChanged()
  }

  const remove = (review: CompEventOut) => {
    if (locked) return
    setBusy(true)
    void deleteWithUndo({
      name: `the comp review "${review.label}"`,
      // The router nulls the grants' link in the same batch and keeps them: a grant is the
      // vesting truth, and the review was only where it came from.
      consequence: 'its grants stay',
      row: feedback.row(review.id),
      request: () => deleteEvent(review.id),
      onDeleted: () => {
        if (current.current.editingId === review.id) setEditingId(null)
        return current.current.onChanged()
      },
      onRestored: () => current.current.onChanged(),
      restoredRow: () => feedback.row(review.id),
      focusAfter: feedback.focusAfterDelete(review.id),
    }).finally(() => setBusy(false))
  }

  return (
    <section className="card comp-reviews">
      <div className="comp-card-head">
        <h2 className="eyebrow">
          Comp reviews
          <InfoHint text={REVIEWS_HINT} />
        </h2>
        {/* Quiet, never natively disabled, while a delete is in flight: one request at a time across
            the panel (its busy flag), as for every row's Edit and Delete. During an edit, or while a
            form saves, that form's dialog has made this button inert already, with the rest of the
            page under it. It opens a dialog, and says whether that dialog is up. */}
        <BusyButton
          ref={addRef}
          id="comp-review-add"
          type="button"
          className="button"
          aria-haspopup="dialog"
          aria-expanded={creating}
          inert={locked}
          onClick={() => {
            setEditingId(null)
            setCreating((open) => !open)
          }}
        >
          Record a comp review
          {draftKept && <span className="comp-draft-kept"> · draft kept</span>}
        </BusyButton>
      </div>
      {/* The rules line (2026-12-08 manage tabs redesign spec §1.5): what a row is. The checks'
          sentences moved to the end of the title's hint (REVIEWS_HINT). */}
      <p className="drill-hint form-rules">One row per comp review — the employer&apos;s Total Pay statement for it.</p>
      {/* The two forms, each in its own dialog (2026-12-09 dialog surfaces spec §4 #3), mounted on
          open: the statement's draft lives here in the panel, so closing keeps it. Escape, × and a
          click outside (D33, replacing D6) run the form's own Cancel, and hold while a save is in
          flight; an edit with changed fields asks first (D35). The caret comes back to the button that
          opened the statement form — and, for an edit, to the row's Edit, or to that button when the
          row has gone. */}
      <Dialog
        id="comp:review-create"
        open={creating}
        title="Record a comp review"
        size="l"
        busy={saving}
        returnTo={addRef}
        onClose={closeCreate}
      >
        <CompReviewForm
          mode="create"
          formRef={createFormRef}
          draft={createDraft}
          onDraftChange={setCreateDraft}
          onCreated={createSaved}
          onCancel={closeCreate}
          onSavingChange={setSaving}
        />
      </Dialog>
      {/* The edit's save closes it by ending the edit (editSaved), and says it saved (2026-12-09 dialog polish
          spec §6.1). A review gone from a reloaded feed — an Undo from a toast — closes it with the edit still on,
          maybe mid-save: no beat then. */}
      <Dialog
        id="comp:review-edit"
        open={editing !== undefined}
        title={`Edit ${(editing ?? lastEdited)?.label ?? 'review'}`}
        size="l"
        busy={saving}
        unsaved={editing !== undefined && editDirty}
        beat={editingId === null}
        returnTo={addRef}
        onClose={closeEdit}
      >
        {lastEdited !== undefined && (
          <CompReviewForm
            key={lastEdited.id}
            mode="edit"
            formRef={editFormRef}
            review={lastEdited}
            onSaved={editSaved}
            onCancel={closeEdit}
            onSavingChange={setSaving}
            onDirtyChange={setEditDirty}
          />
        )}
      </Dialog>
      {reviews.length > 0 && (
        <div className="comp-column-set">
          <span className="eyebrow">Columns</span>
          <Segmented
            variant="toggle"
            size="sm"
            ariaLabel="Comp review columns"
            options={COLUMN_SETS}
            value={columnSet}
            onChange={setColumnSet}
          />
        </div>
      )}
      {reviews.length === 0 && <p className="empty-note">No comp reviews yet — record one from its statement.</p>}
      {/* The scroller renders before its first row: useScrollEdges reads the ref ONCE, at
          mount, so a wrapper that only appears with the first row would never arm (lead note,
          2026-09-13). Empty, it is a zero-height `overflow-x: auto` box. */}
      <div className="comp-scroll" ref={scrollRef}>
        {reviews.length > 0 && (
          <table className="data-table">
            <thead>
              <tr>
                {/* The review and the action cell frame every set: sticky left and right
                    (panels.css, 2026-09-13 polish spec §7). */}
                <th className="col-identity">Review</th>
                {visibleColumns.map((column) => (
                  <th key={column.key} className={column.numeric ? 'num' : undefined}>
                    {column.label}
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {reviews.map((review) => {
                const expanded = expandedId === review.id
                const badge = cycleBadge(review.cycle)
                const context: RowContext = { hasSpecial: review.grant_ids.some((id) => specialIds.has(id)) }
                return (
                  <Fragment key={review.id}>
                    <tr
                      data-comp-review-id={review.id}
                      aria-current={editingId === review.id ? true : undefined}
                      className={review.id === editingId ? 'is-editing' : undefined}
                    >
                      <td className="col-identity">
                        {/* A real button (the accounts-table `.row-toggle` recipe) so the
                            keyboard reaches the expansion; one row open at a time. */}
                        <button
                          type="button"
                          className="row-toggle"
                          aria-expanded={expanded}
                          aria-label={`Toggle the ${review.label} grants and checks`}
                          onClick={() => setExpandedId(expanded ? null : review.id)}
                        >
                          {review.label}
                        </button>
                        {badge !== null && <span className="badge">{badge}</span>}
                        {review.level !== null && <span className="sub"> {review.level}</span>}
                      </td>
                      {/* Every figure is the server's, rendered as it arrived — the computed
                          half is comp_calc's and none of it is re-derived here (global rule 9). */}
                      {visibleColumns.map((column) => (
                        <td
                          key={column.key}
                          className={column.numeric ? 'num' : column.key === 'notes' ? 'comp-notes-cell' : undefined}
                          title={column.title?.(review)}
                        >
                          {column.render(review, context)}
                        </td>
                      ))}
                      {/* Edit on hover / focus, Delete in the row's menu (2026-12-16 secondary tabs
                          UX spec §3.4). The cell stays a table cell as tall as its row: RowActions'
                          group lays the buttons out. */}
                      <td className="row-actions">
                        <RowActions
                          name={review.label}
                          locked={locked}
                          primary={
                            <BusyButton
                              type="button"
                              className="button"
                              aria-label={`Edit the ${review.label} review`}
                              aria-haspopup="dialog"
                              data-edit
                              inert={locked}
                              onClick={() => startEdit(review)}
                            >
                              Edit
                            </BusyButton>
                          }
                          danger={
                            <BusyButton
                              type="button"
                              className="button"
                              aria-label={`Delete the ${review.label} review`}
                              disabled={locked}
                              data-delete
                              onClick={() => remove(review)}
                            >
                              Delete
                            </BusyButton>
                          }
                        />
                      </td>
                    </tr>
                    {expanded && (
                      <tr className="comp-review-detail">
                        <td colSpan={visibleColumns.length + 2}>
                          <ReviewDetail review={review} grants={grants} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
      {/* Keyed by the facts the server derives the steps from — the salary and its date — so an
          edit that moves either asks again, while one that only touches a note does not. */}
      {followed !== undefined && (
        <ReviewFollowUps
          key={`${followed.id}:${followed.current_base}:${followed.new_base}:${followed.base_effective_date}`}
          eventId={followed.id}
          label={followed.label}
        />
      )}
    </section>
  )
}
