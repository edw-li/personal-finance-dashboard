import Dialog from '../dialog/Dialog'
import BusyButton from '../feedback/BusyButton'
import { SaveButton } from '../feedback/SaveButton'
import { SaveStatus } from '../feedback/SaveStatus'
import { useDeleteWithUndo } from '../feedback/useDeleteWithUndo'
import { FormAddSlot, FormInsetClose, FormInsetDiscard } from '../feedback/FormAddSlot'
import { useFormDialog } from '../feedback/useFormDialog'
import { useLatest } from '../reorder/useLatest'
import { useRecordFeedback } from '../portfolio/useRecordFeedback'
import { useRef, useState } from 'react'
import { createRsuGrant, deleteRsuGrant, updateRsuGrant } from '../../api/comp'
import AmountInput from '../AmountInput'
import InfoHint from '../InfoHint'
import RowActions from '../RowActions'
import { useScrollEdges } from '../useScrollEdges'
import type { CompEventOut, GrantKind, RsuGrantCreate, RsuGrantOut, SeedCandidateOut } from '../../types/api'
import { canonicalAmount, isAmount } from '../../utils/amount'
import { formatCurrency, formatCurrencyWhole, formatDate, formatShares } from '../../utils/format'
import { FeedBanner } from '../shell/Feed'
import { isPercentBox, money, vestingDraftOf, vestingOf, withPreset } from './reviewDraft'
import type { VestingDraft } from './reviewDraft'
import { KIND_LABELS, KINDS, PRESET_OPTIONS, grantName, sortReviews } from './reviewFormat'
import type { PresetId } from './reviewFormat'
import { insetFocusAfter } from './insetFocus'

// The router's own fences (app/api/comp.py), quoted so a typo is refused here rather than
// spending a request on a 422 that says the same thing.
const YEAR_MIN = 1990
const YEAR_MAX = 2100
const SHARES_MAX = 100_000_000

interface GrantFormState extends VestingDraft {
  kind: GrantKind
  label: string
  /** The linked review's id as the select holds it; '' is None. */
  comp_event_id: string
  focal_year: string
  grant_date: string
  shares: string
  grant_price: string
  grant_value: string
  first_vest_date: string
  vest_quantum: string
  award_id: string
  notes: string
}

// A new grant opens as what most grants are: a focal grant on the statements' common 4-year
// quarterly shape. Vest rounding defaults to single shares — a pre-split grant's split is typed in
// (or arrives with a seed chip).
const EMPTY_GRANT: GrantFormState = {
  kind: 'refresh', label: '', comp_event_id: '', focal_year: '', grant_date: '', shares: '',
  grant_price: '', grant_value: '', preset: 'quarterly_4y', cliff: '', step: '',
  first_vest_date: '', vest_quantum: '1', award_id: '', notes: '',
}

// The router's fence for the vest-rounding box (app/api/comp.py VEST_QUANTUM_MAX).
const VEST_QUANTUM_MAX = 1000

const AWARD_ID_HINT = 'Copy the award ID from your broker once the grant appears there'

// The card's title hint: its own two sentences, then the rules paragraph's others, moved here
// verbatim (2026-12-08 manage tabs redesign spec §1.5) — AFTER, so the button's name, read off its
// first four words (hintLabel), stays the same.
const GRANTS_HINT =
  "Grant parameters only — the schedule is computed. Dashboard-only: workbook imports never touch grants. Each grant carries its own vesting — the first vest's share, then every later quarter's — and its kind only says what it is. Vest rounding is the broker's per-vest share multiple: 1 for single shares, the split factor for a grant made before a stock split (each vest floors to it; the final vest trues up). A grant linked to a comp review feeds that review's checks."

/**
 * The grants table and the one form that doubles as add-row and row editor (the house
 * add-or-edit idiom). It owns its form state, and the page hands it a replaced `grants` array rather than
 * remounting it — so a failed reload cannot destroy a half-typed row.
 *
 * A grant carries its own schedule (2026-12-06 spec §2.2, §8.3): the first vest's share and every
 * later quarter's, picked as a preset or typed as Custom. Its KIND — New hire, Focal or Special —
 * says what the grant is and implies none of that: a special can vest over two years beside a
 * focal grant vesting over four. The rest of the boxes are the statement's facts (the grant date,
 * the target value), the broker's award ID once the grant reaches the broker, and the review the
 * grant came from, whose checks it then feeds.
 *
 * Labels name the grant wherever this card's words would otherwise be the review form's on the
 * same page ("Grant focal year", "Grant notes", "Price at grant"). The boxes the statement names
 * itself keep its words — Grant date, Target value, Vesting, Award ID — as the statement form's
 * grant rows do; those rows sit in their own "Grant N" groups, which is what tells them apart.
 */
export default function RsuGrantsPanel({
  grants,
  seedCandidates,
  events,
  onChanged,
}: {
  grants: RsuGrantOut[]
  seedCandidates: SeedCandidateOut[]
  /** The comp reviews the Review select offers — the page's other feed, null until it lands. */
  events: CompEventOut[] | null
  onChanged: () => void | Promise<void>
}) {
  const [form, setForm] = useState<GrantFormState>(EMPTY_GRANT)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Single-flight across the panel (SecuritiesPanel's busy flag).
  const [busy, setBusy] = useState(false)
  const { formRef: editorRef, state: saveState, ...feedback } = useRecordFeedback(form, grants, 'data-grant-id')
  const current = useLatest({ onChanged, editingId })
  const deleteWithUndo = useDeleteWithUndo()
  const cancelEdit = () => {
    if (busy) return
    feedback.focusRow(editingId)
    setEditingId(null)
    setForm(EMPTY_GRANT)
    feedback.begin(EMPTY_GRANT)
    setError(null)
  }
  // The row in edit, for the dialog's subtitle (the inset head's mode words, spec §1.1): "Edit grant"
  // and the row's own label.
  const editingGrant = editingId === null ? undefined : grants.find((grant) => grant.id === editingId)
  // The list first, the form on demand, in a dialog (2026-12-09 dialog surfaces spec §4 #1, §10.1):
  // it opens from the "+ New grant" slot, a row's Edit or a seed chip — never by itself for an empty
  // list (D10) — and an add's save closes it (D15). Its × and Escape put an add away, draft kept,
  // and during an edit run the edit's own Cancel. A save in flight holds Close, × and Escape, so its
  // status or refusal is never put away unread — this form's own saving flag, not the panel's busy,
  // which a delete sets too. The caret opens in Label, never on the Kind picker above it.
  const dialog = useFormDialog({
    id: 'comp:grant-form',
    formRef: editorRef,
    editing: editingId !== null,
    status: saveState.status,
    dirty: feedback.dirty,
    title: editingId !== null ? 'Edit grant' : 'New grant',
    subtitle: editingGrant?.label,
    size: 'l',
    onCancelEdit: cancelEdit,
    focusOnOpen: '#grant-label',
  })
  // Taken apart first: the hooks lint reads every member of an object that carries a ref as a ref.
  const { shown, open: openInset, slotRef } = dialog
  // The table's edge cue (data-scroll-more) — the reviews table's hook: thirteen nowrap columns
  // run on under the pinned actions at any card width (spec §3.2). Kept above the conditional
  // scroller, so `active` arms it when the first grant lands.
  const scrollRef = useRef<HTMLDivElement>(null)
  useScrollEdges(scrollRef, grants.length > 0)

  const set = (field: Exclude<keyof GrantFormState, 'kind' | 'preset'>) => (value: string) =>
    setForm((f) => ({ ...f, [field]: value }))

  // The reviews in the order they took effect — the reviews table's own order. A link the list
  // cannot name yet (the reviews feed still loading, or failed) keeps an option of its own: a
  // select whose value matches no option SHOWS its first one, and "None" would be a lie about a
  // grant that is linked.
  const reviews = events === null ? [] : sortReviews(events)
  const unnamedLink =
    form.comp_event_id !== '' && !reviews.some((review) => String(review.id) === form.comp_event_id)

  const startEdit = (grant: RsuGrantOut) => {
    setEditingId(grant.id)
    // The server's own quantized strings, verbatim: nothing is reformatted on the way into a
    // box whose contents are about to be sent back. `shares` is the one int on the wire.
    const next: GrantFormState = {
      kind: grant.kind,
      label: grant.label,
      comp_event_id: grant.comp_event_id === null ? '' : String(grant.comp_event_id),
      focal_year: grant.focal_year === null ? '' : String(grant.focal_year),
      grant_date: grant.grant_date ?? '',
      shares: String(grant.shares),
      grant_price: grant.grant_price,
      grant_value: grant.grant_value ?? '',
      // The stored pair read as the preset it is BY VALUE ("0.2500" is the 1-year cliff's
      // "0.25"), or as Custom in its own percents — so a shape no preset names survives an edit
      // digit for digit.
      ...vestingDraftOf(grant.cliff_pct, grant.step_pct),
      first_vest_date: grant.first_vest_date,
      vest_quantum: String(grant.vest_quantum),
      award_id: grant.award_id ?? '',
      notes: grant.notes ?? '',
    }
    setForm(next)
    feedback.begin(next)
    setError(null)
    feedback.reveal('#grant-label')
  }

  /**
   * Prefill from a seed chip — never a POST. The chip is an offer built out of a comp review
   * whose statement lists focal RSUs and a conversion price with no grant linked to it yet, and
   * the user still has to look at it: a grant counts WHOLE shares while the statement's RSUs are
   * a 4dp Numeric, so a fractional count arrives in the box truncated, and the grant it becomes
   * is the vesting truth for years afterwards.
   */
  const prefill = (seed: SeedCandidateOut) => {
    // The chip fills the form, so the form comes on screen first (spec §1.6) — committed before
    // the reveal below looks for Label.
    openInset()
    // Any open edit is dropped first: seeding the boxes while a row is being edited would
    // PATCH that row with this offer the moment Save was pressed.
    feedback.begin(EMPTY_GRANT)
    feedback.reveal('#grant-label')
    setEditingId(null)
    setError(null)
    setForm({
      ...EMPTY_GRANT,
      kind: seed.kind,
      label: seed.label,
      // The link is the point: saved, the grant feeds that review's checks and the chip goes.
      comp_event_id: String(seed.comp_event_id),
      focal_year: String(seed.focal_year),
      grant_date: seed.grant_date ?? '',
      // Today's units at 4dp ("3600.0000"); the column behind the box is whole shares, so the
      // integer part is what the box takes. A fractional remainder is not silently rounded
      // up — the fence below catches a zero.
      shares: String(parseInt(seed.shares, 10)),
      grant_price: seed.grant_price,
      // The statements' common shape; a grant that vests otherwise is one select away.
      preset: 'quarterly_4y',
      first_vest_date: seed.first_vest_date,
      // The review's split factor: a grant made before a split vests in whole pre-split shares.
      vest_quantum: String(seed.vest_quantum),
    })
  }

  const submit = () => {
    if (busy) return
    const label = form.label.trim()
    const shares = form.shares.trim()
    const price = form.grant_price.trim()
    if (!label || !shares || !price || !form.first_vest_date) {
      // An empty string reaches the API as `""` and 422s as an opaque decimal-parse error
      // (TransactionsPanel's Task 14 review M2 lesson).
      setError('Label, shares, price and the first vest date are required')
      feedback.refuse(!label ? '#grant-label' : !shares ? '#grant-shares' : !price ? '#grant-price' : '#grant-first-vest')
      return
    }
    const yearText = form.focal_year.trim()
    const year = yearText === '' ? null : Number(yearText)
    if (year !== null && (!Number.isInteger(year) || year < YEAR_MIN || year > YEAR_MAX)) {
      // The server's own sentence: a year is a year on both sides, so quoting it keeps one
      // wording for one rule.
      setError(`focal_year must be between ${YEAR_MIN} and ${YEAR_MAX}`)
      feedback.refuse('#grant-focal-year')
      return
    }
    if (!/^\d+$/.test(shares)) {
      // The column is a whole-share int, and the box is not a decimal one: "480.6" would
      // reach the API as a float and 422 on a type the user never typed.
      setError('Shares must be a whole number')
      feedback.refuse('#grant-shares')
      return
    }
    if (Number(shares) < 1 || Number(shares) > SHARES_MAX) {
      // The server's own sentence — a share count is a share count on both sides.
      setError(`shares must be between 1 and ${SHARES_MAX}`)
      feedback.refuse('#grant-shares')
      return
    }
    // Canonicalized ONCE, above the gate, and used by both the positivity check and the
    // body: two separate calls could be given different options by a later edit, and the
    // check would then be judging text the wire never sees.
    const canonical = canonicalAmount(price, { expressions: false })
    if (!isAmount(price, { expressions: false })) {
      // Exponent notation has NO 422 behind it: "1e-3" parses server-side as a perfectly
      // legal Decimal 0.001 and is stored (src/utils/amount.ts refuses exponents for that
      // exact reason). This gate is the only thing between that text and the column.
      //
      // { expressions: false } throughout, matching the kind="plain" box: grant_price is a
      // Numeric(14,4) and the evaluator quantizes to 2dp, so an evaluated "=1/8" would
      // store 0.13 for an eighth. Tolerant entry still applies — "$129.57" and a grouped
      // "1,205.50" are accepted and canonicalized; only "=" is refused.
      setError('Price at grant must be a number')
      feedback.refuse('#grant-price')
      return
    }
    if (Number(canonical) <= 0) {
      // The CANONICAL value, not the typed text: Number('$129.57') is NaN, and NaN <= 0 is
      // false — a tolerant entry would slip straight past a raw comparison.
      setError('grant_price must be positive')
      feedback.refuse('#grant-price')
      return
    }
    // The target value is money (Numeric(14,2), kind="money"), so "=" evaluates exactly as the
    // box does; the same exponent hole as the price is closed by the same gate.
    const value = money(form.grant_value)
    if (value !== null && !isAmount(form.grant_value)) {
      setError('Target value must be a number')
      feedback.refuse('#comp-grant-value')
      return
    }
    if (value !== null && Number(value) < 0) {
      setError('grant_value must be >= 0')
      feedback.refuse('#comp-grant-value')
      return
    }
    const vesting = vestingOf(form)
    if (vesting === null) {
      // percent.ts's hole once more: "1e1" is a legal Decimal, stored as ten percent, unasked.
      // Whether the cliff and step make a whole number of vests is the server's to answer —
      // its sentence names the step it was given.
      setError('Cliff and step must be plain percents, like 6.25')
      // The statement form's test (isPercentBox): a cliff typed "12.5%" is fine, so the step is
      // the box to fix.
      feedback.refuse(isPercentBox(form.cliff) ? '#comp-grant-step' : '#comp-grant-cliff')
      return
    }
    const quantumText = form.vest_quantum.trim()
    if (
      !/^\d+$/.test(quantumText) ||
      Number(quantumText) < 1 ||
      Number(quantumText) > VEST_QUANTUM_MAX
    ) {
      // The server's own sentence — a count is a count on both sides.
      setError(`vest_quantum must be between 1 and ${VEST_QUANTUM_MAX}`)
      feedback.refuse('#grant-vest-quantum')
      return
    }
    setBusy(true)
    setError(null)
    // The FULL row on both verbs (Task 4 review M6's binding): the router validates the
    // MERGED grant, so a delta PATCH would 422 on a stored field this form never touched.
    // Every nullable column — focal_year, notes, grant_date, grant_value, award_id and
    // comp_event_id — travels as an explicit null when its box is blank, which on PATCH is what
    // CLEARS it. The cliff and step are the preset's own strings ("0.25" for a stored "0.2500" —
    // the same Numeric(7,4) value) or the custom percents shifted digit for digit.
    const body: RsuGrantCreate = {
      kind: form.kind,
      label,
      focal_year: year,
      shares: Number(shares),
      // The wire belt: blur usually canonicalized already, but a submit reached without one
      // (a mouse user who types and clicks Save) must not ship "$129.57" to a Decimal
      // column. Expressionless, like the gate above and the box itself.
      grant_price: canonical,
      first_vest_date: form.first_vest_date,
      ...vesting,
      vest_quantum: Number(quantumText),
      notes: form.notes.trim() || null,
      grant_date: form.grant_date || null,
      grant_value: value,
      award_id: form.award_id.trim() || null,
      comp_event_id: form.comp_event_id === '' ? null : Number(form.comp_event_id),
    }
    const request = editingId !== null ? updateRsuGrant(editingId, body) : createRsuGrant(body)
    void saveState.run(() => request.then((saved) => {
      // Focus before resetting: an AmountInput blur must commit into the old form.
      if (editingId !== null) feedback.focusRow(editingId)
      else document.getElementById('grant-label')?.focus()
      setForm(EMPTY_GRANT)
      feedback.saved(EMPTY_GRANT, saved?.id ?? editingId, true)
      setEditingId(null)
      return current.current.onChanged()
    })).finally(() => setBusy(false))
  }

  const remove = (grant: RsuGrantOut) => {
    if (busy) return
    setBusy(true)
    void deleteWithUndo({
      name: `the ${grantName(grant.label)}`,
      row: feedback.row(grant.id),
      request: () => deleteRsuGrant(grant.id),
      onDeleted: () => {
        if (current.current.editingId === grant.id) {
          setEditingId(null)
          setForm(EMPTY_GRANT)
          feedback.begin(EMPTY_GRANT)
        }
        return current.current.onChanged()
      },
      onRestored: () => current.current.onChanged(),
      restoredRow: () => feedback.row(grant.id),
      focusAfter: insetFocusAfter(feedback.focusAfterDelete(grant.id), editorRef, slotRef),
    }).finally(() => setBusy(false))
  }

  return (
    <section className="card">
      <h2 className="eyebrow">
        {/* The title alone names the form below: the whole heading would add the ⓘ's own name. */}
        <span id="rsu-grants-title">RSU grants</span>
        <InfoHint text={GRANTS_HINT} />
      </h2>
      {/* The rules line (2026-12-08 manage tabs redesign spec §1.5), corrected: the schedule is the
          Vesting view's now, not "below". The paragraph's other sentences moved to the end of the
          title's hint (GRANTS_HINT). */}
      <p className="drill-hint form-rules">
        Parameters, not tranches: each grant&apos;s vests are recomputed from these fields on every
        read — the schedule is on Vesting.
      </p>
      {seedCandidates.length > 0 && (
        <>
          <p className="drill-hint">
            Comp reviews whose statement lists focal RSUs and a conversion price, with no grant
            linked yet. A chip fills the form in and never saves it: a grant counts whole shares,
            so a fractional count lands in the box truncated, and the grant it becomes is the
            vesting truth for years. Check the boxes before saving.
          </p>
          <div className="chip-row">
            {seedCandidates.map((seed) => (
              <button
                key={seed.comp_event_id}
                type="button"
                className="button"
                // The offer opens in the grant form's dialog (spec §4 #1).
                aria-haspopup="dialog"
                // Shut mid-save, like every other button on this panel: a save's echo resets
                // the form (submit's `setForm(EMPTY_GRANT)`), so an offer prefilled while one
                // was in flight would be wiped a moment after it was clicked.
                disabled={busy}
                onClick={() => prefill(seed)}
              >
                {`Add ${seed.label} — ${formatShares(seed.shares)} sh @ ${formatCurrency(seed.grant_price)}`}
              </button>
            ))}
          </div>
        </>
      )}
      {grants.length === 0 ? (
        <p className="empty-note">No grants yet.</p>
      ) : (
        <div className="comp-scroll" ref={scrollRef}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Label</th>
                <th>Kind</th>
                <th className="num">Focal year</th>
                <th>Granted</th>
                <th className="num">Shares</th>
                <th className="num">Price</th>
                <th>First vest</th>
                <th className="num">Vests</th>
                <th className="num">Vested</th>
                <th className="num">Unvested</th>
                <th>Award</th>
                <th>Notes</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {grants.map((grant) => (
                <tr key={grant.id} data-grant-id={grant.id} aria-current={editingId === grant.id ? true : undefined} className={grant.id === editingId ? 'is-editing' : undefined}>
                  <td>
                    {grant.label}
                    {/* The server's own flag, judged against its day: the statement commits the
                        grant and the schedule counts it already, but the broker has nothing yet. */}
                    {grant.pending && (
                      <span className="badge" data-status="pending" title={`The grant date, ${formatDate(grant.grant_date)}, is still ahead`}>
                        Pending
                      </span>
                    )}
                    {/* Granted, and still without the broker's award ID: the badge names what to
                        copy, and where from. A pending grant has none to copy yet, and an
                        undated one cannot say it is granted. */}
                    {grant.award_id === null && !grant.pending && grant.grant_date !== null && (
                      <span className="badge" title={AWARD_ID_HINT}>
                        Add award ID
                      </span>
                    )}
                    {/* A stored grant the vest engine refuses still lists, with zero computed
                        shares; the server's sentences say why, on its own row, in the words the
                        schedule card uses for its notes. */}
                    {grant.warnings.map((warning) => (
                      <p className="hint" key={warning}>
                        {warning}
                      </p>
                    ))}
                  </td>
                  <td>
                    <span className="badge">{KIND_LABELS[grant.kind]}</span>
                  </td>
                  <td className="num">{grant.focal_year ?? '—'}</td>
                  {/* The grant date, then the value at grant — the statement's target value
                      where it gave one, else shares × price — both the server's. */}
                  <td>
                    {formatDate(grant.grant_date)}
                    {grant.value_at_grant !== null && (
                      <span className="sub"> · {formatCurrencyWhole(grant.value_at_grant)}</span>
                    )}
                  </td>
                  {/* The three counts on the right are the SERVER's, judged against its own
                      day — never re-derived here (global rule 9). A non-unit vest rounding
                      rides the shares cell rather than owning a column of its own. */}
                  <td className="num">
                    {formatShares(grant.shares)}
                    {grant.vest_quantum !== 1 && (
                      <span className="sub"> ×{grant.vest_quantum}</span>
                    )}
                  </td>
                  <td className="num">{formatCurrency(grant.grant_price)}</td>
                  <td>{formatDate(grant.first_vest_date)}</td>
                  <td className="num">{grant.vest_count}</td>
                  <td className="num">{formatShares(grant.vested_shares)}</td>
                  <td className="num">{formatShares(grant.unvested_shares)}</td>
                  <td>{grant.award_id ?? '—'}</td>
                  {/* The cell ellipsises a long note (CompPage.css), so the full text is the
                      hover title — `undefined`, never null, or React would render a literal
                      title="null" on every unnoted row. */}
                  <td className="comp-notes-cell" title={grant.notes ?? undefined}>
                    {grant.notes ?? '—'}
                  </td>
                  {/* Edit on hover / focus, Delete in the row's menu (2026-12-16 secondary tabs UX
                      spec §3.4). The cell stays a table cell as tall as its row — a grant's warning
                      line makes a tall one: RowActions' group lays the buttons out. */}
                  <td className="row-actions">
                    <RowActions
                      name={grantName(grant.label)}
                      locked={busy}
                      primary={
                        <BusyButton
                          type="button"
                          className="button"
                          aria-label={`Edit the ${grantName(grant.label)}`}
                          aria-haspopup="dialog"
                          // Same reason as the seed chips above and the Delete in the menu: this
                          // fills the form from the row, and a save landing a moment later would
                          // reset it out from under the click.
                          disabled={busy}
                          data-edit inert={busy} onClick={() => startEdit(grant)}
                        >
                          Edit
                        </BusyButton>
                      }
                      danger={
                        <BusyButton
                          type="button"
                          className="button"
                          aria-label={`Delete the ${grantName(grant.label)}`}
                          disabled={busy}
                          data-delete onClick={() => remove(grant)}
                        >
                          Delete
                        </BusyButton>
                      }
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {/* The slot under the list (2026-12-08 manage tabs redesign spec §3.2), always there: the dialog
          hands the caret back to it (2026-12-09 dialog surfaces spec §3.3). Before the dialog, so its
          ref is set when the dialog reads it. Its reveal is Edit's own: the caret lands in Label,
          never on the Kind picker above it. "· draft kept" only for an add draft — an edit's boxes
          are the row's. */}
      <FormAddSlot
        inset={dialog}
        label="+ New grant"
        draftKept={editingId === null && feedback.dirty}
        onOpen={() => feedback.reveal('#grant-label')}
      />
      {/* Named, so its boxes ("Kind", "First vest", "Award ID"…) are told apart from the
          statement form's same-named ones in this section. Drawn as an inset (2026-12-08 manage
          tabs redesign spec §1.1, §1.3) inside its dialog, which is its frame and carries the
          head's title and mode words: the boxes in four groups that follow their typing order and
          only add the breaks, then the foot. It never unmounts: closed, it waits out of the page,
          hidden as before (spec §10.1, C7). */}
      <Dialog {...dialog.dialogProps}>
        <form
          ref={editorRef}
          aria-labelledby="rsu-grants-title"
          onChangeCapture={() => { setError(null); saveState.clearError() }}
          className="form-inset comp-grant-form"
          hidden={!shown}
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <div className="form-inset-head">
            <h3 className="form-inset-title">{editingId !== null ? 'Edit grant' : 'New grant'}</h3>
            {editingGrant !== undefined && <span className="form-inset-mode">{editingGrant.label}</span>}
          </div>
          <fieldset className="form-group">
            <legend className="form-group-title">Grant</legend>
            <div className="form-fields">
              <label className="form-field">
                Kind
                {/* dedicated handler: kind is a union, the string setter cannot write it */}
                <select
                  className="field-input"
                  value={form.kind}
                  onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value as GrantKind }))}
                >
                  {KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {KIND_LABELS[kind]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="form-field">
                Label
                <input
                  // The form's first TYPED entry field (the Kind select above it is deliberately
                  // skipped), so the save-success path can hand the caret back to it by id —
                  // spec §5.1's focus-return.
                  id="grant-label"
                  className="field-input"
                  value={form.label}
                  onChange={(e) => set('label')(e.target.value)}
                />
              </label>
              <label className="form-field">
                Review
                <select
                  id="comp-grant-review"
                  className="field-input"
                  value={form.comp_event_id}
                  onChange={(e) => set('comp_event_id')(e.target.value)}
                >
                  <option value="">None</option>
                  {reviews.map((review) => (
                    <option key={review.id} value={String(review.id)}>
                      {review.label}
                    </option>
                  ))}
                  {unnamedLink && <option value={form.comp_event_id}>The linked review</option>}
                </select>
              </label>
              <label className="form-field">
                Grant focal year
                <input
                  id="grant-focal-year"
                  className="field-input"
                  inputMode="numeric"
                  value={form.focal_year}
                  onChange={(e) => set('focal_year')(e.target.value)}
                />
              </label>
            </div>
          </fieldset>
          <fieldset className="form-group">
            <legend className="form-group-title">Terms</legend>
            <div className="form-fields">
              <label className="form-field">
                Grant date
                <input
                  id="comp-grant-date"
                  className="field-input"
                  type="date"
                  value={form.grant_date}
                  onChange={(e) => set('grant_date')(e.target.value)}
                />
              </label>
              <label className="form-field">
                Shares
                <input
                  id="grant-shares"
                  className="field-input"
                  inputMode="numeric"
                  value={form.shares}
                  onChange={(e) => set('shares')(e.target.value)}
                />
              </label>
              <label className="form-field">
                Price at grant
                {/* Select-all on focus, canonical on blur. kind="plain" by the app-wide scale rule —
                    grant_price is a Numeric(14,4), so a "$50.13" money echo over a stored 50.1250
                    would be a lie, and plain also refuses the 2dp "=" evaluator this column has no
                    use for. Shares, the focal year and the vest rounding are WHOLE-number boxes and
                    stay plain inputs with their own integer gates. */}
                <AmountInput id="grant-price" kind="plain" value={form.grant_price} onValueChange={set('grant_price')} />
              </label>
              <label className="form-field">
                Target value
                {/* The statement's own dollar figure for the grant (Numeric(14,2)); blank, the server
                    values the grant at shares × price. */}
                <AmountInput id="comp-grant-value" value={form.grant_value} onValueChange={set('grant_value')} />
              </label>
            </div>
          </fieldset>
          <fieldset className="form-group">
            <legend className="form-group-title">Vesting</legend>
            <div className="form-fields">
              <label className="form-field">
                Vesting
                <select
                  id="comp-grant-vesting"
                  className="field-input"
                  value={form.preset}
                  onChange={(e) => setForm((f) => ({ ...f, ...withPreset(f, e.target.value as PresetId) }))}
                >
                  {PRESET_OPTIONS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.label}
                    </option>
                  ))}
                </select>
              </label>
              {form.preset === 'custom' && (
                <>
                  <label className="form-field">
                    Cliff %
                    <AmountInput id="comp-grant-cliff" kind="percent" value={form.cliff} onValueChange={set('cliff')} />
                  </label>
                  <label className="form-field">
                    Step %
                    <AmountInput id="comp-grant-step" kind="percent" value={form.step} onValueChange={set('step')} />
                  </label>
                </>
              )}
              <label className="form-field">
                First vest
                <input
                  id="grant-first-vest"
                  className="field-input"
                  type="date"
                  value={form.first_vest_date}
                  onChange={(e) => set('first_vest_date')(e.target.value)}
                />
              </label>
              <label className="form-field">
                Vest rounding
                {/* Shares-per-vest rounding (spec §1): each vest floors the cumulative entitlement to
                    a multiple of this, and the final vest trues up. 1 for single shares; a grant made
                    before a stock split vests in whole pre-split shares — the split factor. */}
                <input
                  id="grant-vest-quantum"
                  className="field-input"
                  inputMode="numeric"
                  value={form.vest_quantum}
                  onChange={(e) => set('vest_quantum')(e.target.value)}
                />
              </label>
            </div>
          </fieldset>
          <fieldset className="form-group">
            <legend className="form-group-title">Records</legend>
            <div className="form-fields">
              <label className="form-field">
                Award ID
                <input
                  id="comp-grant-award"
                  className="field-input"
                  // The column's own width (String(40)); blank is null, and the server trims.
                  maxLength={40}
                  value={form.award_id}
                  onChange={(e) => set('award_id')(e.target.value)}
                />
              </label>
              <label className="form-field form-field-wide">
                Grant notes
                <input
                  className="field-input"
                  value={form.notes}
                  onChange={(e) => set('notes')(e.target.value)}
                />
              </label>
            </div>
          </fieldset>
          {/* Every inset's foot order (spec §1.4): the submit, Cancel in edit mode, Close in add
              mode, then the status text and any refusal. Each element is today's, unchanged. */}
          <div className="form-inset-foot">
            <SaveButton type="submit" className="button button-primary" state={saveState} inert={busy && saveState.status !== 'saving'}>
              {editingId !== null ? 'Save grant' : 'Add grant'}
            </SaveButton>
            {editingId !== null && (
              <BusyButton
                type="button"
                className="button"
                aria-label="Cancel the grant edit"
                onClick={cancelEdit}
                inert={busy}
              >
                Cancel
              </BusyButton>
            )}
            {/* Add mode's Close (spec §1.2): renders only while the dialog is closable, and is named
                for the form it shuts — "Close the new grant form". */}
            <FormInsetClose inset={dialog} what="new grant" />
            {/* Discard draft (2026-12-09 dialog polish spec §5): for the draft the slot calls kept. The
                add's own empty form, its refusals cleared; in add mode the baseline is already empty. */}
            <FormInsetDiscard
              inset={dialog}
              draft={editingId === null && feedback.dirty}
              what="new grant"
              onDiscard={() => {
                setForm(EMPTY_GRANT)
                setError(null)
                saveState.clearError()
              }}
            />
            <SaveStatus state={saveState} />
            <FeedBanner error={error} />
          </div>
        </form>
      </Dialog>
    </section>
  )
}
