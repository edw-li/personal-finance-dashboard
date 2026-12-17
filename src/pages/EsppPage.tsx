import Disclosure from '../components/Disclosure'
import Dialog from '../components/dialog/Dialog'
import { useDetailPanel } from '../components/details/DetailPanelProvider'
import { useFormDialog } from '../components/feedback/useFormDialog'
import { FormAddSlot, FormInsetClose, FormInsetDiscard } from '../components/feedback/FormAddSlot'
import BusyButton from '../components/feedback/BusyButton'
import { SaveButton } from '../components/feedback/SaveButton'
import { SaveStatus } from '../components/feedback/SaveStatus'
import { flashElement, revealEditor, revealRow, useEscapeCancel } from '../components/feedback/reveal'
import { armGrowIn, collapseOut } from '../components/feedback/rowMotion'
import { undoBatch } from '../api/lifecycle'
import { useToast } from '../components/ToastProvider'
import { cancelFrame, nextFrame } from '../components/reorder/reorderDom'
import { useSaveState } from '../components/feedback/useSaveState'
import { useDeleteWithUndo } from '../components/feedback/useDeleteWithUndo'
import { useLatest } from '../components/reorder/useLatest'
import { useRecordFeedback } from '../components/portfolio/useRecordFeedback'
import { LocalSectionNav, LocalSectionPanel, useLocalSections } from '../components/shell/LocalSections'
import { useLocalSectionVisible } from '../components/shell/localSectionContext'
import Segmented from '../components/shell/Segmented'
import { Fragment, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ApiError, describeLoadFailures, errorDetail } from '../api/client'
import {
  createLot,
  createOffering,
  createPeriod,
  deleteLot,
  deleteOffering,
  deletePeriod,
  fetchLots,
  fetchModeler,
  fetchOfferings,
  fetchPeriods,
  updateLot,
  updateLotLogged,
  updateOffering,
  updateOfferingLogged,
  updatePeriod,
  updatePeriodLogged,
} from '../api/espp'
import type { ModelerParams } from '../api/espp'
import { fetchPriceHistory } from '../api/prices'
import { getSnapshot, setSnapshot } from '../api/snapshotCache'
import AmountInput from '../components/AmountInput'
import InfoHint from '../components/InfoHint'
import RowActions from '../components/RowActions'
import StatTile from '../components/StatTile'
import EsppPriceCard from '../components/espp/EsppPriceCard'
import LimitChainMeter from '../components/espp/LimitChainMeter'
import LotAnatomyCard from '../components/espp/LotAnatomyCard'
import PositionStrip from '../components/espp/PositionStrip'
import ResetWatchBanner from '../components/espp/ResetWatchBanner'
import { useLoggedFix } from '../components/espp/useLoggedFix'
import Feed, { FeedBanner } from '../components/shell/Feed'
import { useScrollEdges } from '../components/useScrollEdges'
import PageFrame from '../components/shell/PageFrame'
import { FEED_SKELETON } from '../components/skeletonMetrics'
import type {
  EsppLotCreate,
  EsppLotOut,
  EsppLotsResponse,
  EsppLotUpdate,
  EsppModelerOut,
  EsppModelerPeriod,
  EsppOfferingCreate,
  EsppOfferingOut,
  EsppFmvSource,
  EsppPeriodCreate,
  EsppPeriodOut,
  EsppResetSuggestion,
  PricePoint,
} from '../types/api'
import { canonicalAmount, isAmount } from '../utils/amount'
import { formatCurrency, formatDate, formatPct, formatShares } from '../utils/format'
import { addDays, todayIso } from '../utils/months'
import { shiftPoint } from '../utils/percent'
import { compareDecimals } from '../sandbox/decimal'
import {
  ESPP_RATE_RANGE,
  PURCHASE_COST_HINT,
  anniversary,
  differsByMoreThanHalfCent,
  isPlanRate,
} from '../utils/espp'
import '../components/panels.css'
import '../theme/refined.css'
import '../components/espp/espp.css'
import '../components/espp/charts.css'
import './EsppPage.css'

function message(err: unknown, fallback: string): string {
  // 404/409/422 details are the server's own sentences — rendered verbatim (house note).
  return err instanceof ApiError ? err.message : fallback
}

// The page's three views — PAGE_SECTIONS' ids (below), spelled once so the panels can take a
// `goTo(section)` door (2026-09-13 polish spec §14) without reaching for the page's constant.
type EsppSection = 'summary' | 'lots' | 'purchase'

// ── Lots ────────────────────────────────────────────────────────────────────────────────

interface LotFormState {
  purchase_date: string
  qualifying_date: string
  shares: string
  subscription_price: string
  purchase_fmv: string
  purchase_price: string
  sold_date: string
  sold_price: string
  notes: string
}

const EMPTY_LOT: LotFormState = {
  purchase_date: '', qualifying_date: '', shares: '', subscription_price: '',
  purchase_fmv: '', purchase_price: '', sold_date: '', sold_price: '', notes: '',
}

function disposition(lot: EsppLotOut): string {
  if (lot.is_sold) return lot.qualified ? 'Sold (qualified)' : 'Sold (unqualified)'
  if (lot.qualified) return 'Qualified'
  // days_until_qualified is null only for sold rows, but the type allows it here too.
  const days = lot.days_until_qualified
  if (days === null) return 'Qualifying'
  return `Qualifying in ${days} ${days === 1 ? 'day' : 'days'}`
}

// The covering offering: greatest offering_start <= the date (ISO strings compare as
// dates). Mirrors espp_calc._resolve_subscription so the prefill and the model agree.
function coveringOffering(offerings: EsppOfferingOut[], isoDate: string): EsppOfferingOut | null {
  let covering: EsppOfferingOut | null = null
  for (const offering of offerings) {
    if (offering.offering_start <= isoDate) covering = offering
  }
  return covering
}

/**
 * The lots table and the one form that doubles as add-row and row editor (TransactionsPanel
 * idiom). It owns its form state, and the page hands it a replaced `lots` payload rather
 * than remounting it — so a modeler or offerings refetch cannot destroy a half-typed row.
 */
function LotsPanel({
  data,
  offerings,
  highlightId,
  onChanged,
}: {
  data: EsppLotsResponse
  // The prefill source for a new lot's subscription price; empty until the offerings feed
  // answers (a prefill nobody has data for simply does not run).
  offerings: EsppOfferingOut[]
  // The lot the anatomy chart is pointing at (spec §5.6), or null.
  highlightId: number | null
  onChanged: () => void | Promise<void>
}) {
  const [expandedLot, setExpandedLot] = useState<number | null>(null)
  const [form, setForm] = useState<LotFormState>(EMPTY_LOT)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Single-flight across the panel (SecuritiesPanel's busy flag).
  const [busy, setBusy] = useState(false)
  const { formRef: editorRef, state: saveState, ...feedback } = useRecordFeedback(form, data.lots, 'data-lot-id')
  const current = useLatest({ onChanged, editingId })
  const deleteWithUndo = useDeleteWithUndo()
  // The server's checks (2026-12-06 spec §2, §4): a stored date earlier than the first qualifying
  // day, an FMV that is not the purchase-day close, a price off the rounded plan price. Absent on a
  // pre-batch payload, which simply lists nothing.
  const fix = useLoggedFix()
  const checkedLots = data.lots.filter((lot) => (lot.warnings ?? []).length > 0)
  const quietFix = (key: string) => busy || (fix.pending !== null && fix.pending !== key)
  const keptDraft = useRef(EMPTY_LOT)
  const cancelEdit = () => {
    if (busy) return
    feedback.focusRow(editingId)
    setEditingId(null)
    setForm(keptDraft.current)
    feedback.begin(EMPTY_LOT)
    setError(null)
  }
  const editor = useFormDialog({
    id: 'espp:lot', formRef: editorRef, editing: editingId !== null, status: saveState.status,
    dirty: feedback.dirty, onCancelEdit: cancelEdit, focusOnOpen: '#lot-purchase-date',
    title: editingId === null ? 'Add Lot' : 'Edit Lot', size: 'l',
    subtitle: editingId === null ? undefined : formatDate(data.lots.find(row => row.id === editingId)?.purchase_date),
  })
  const { dialogProps, shown, slotRef } = editor
  const panel = useDetailPanel()
  useEscapeCancel(editorRef, cancelEdit, !panel && editingId !== null && !busy)
  // The lots scroller's edge cue (data-scroll-more, spec §7) — the shared hook; null-safe.
  const scrollRef = useRef<HTMLDivElement>(null)
  useScrollEdges(scrollRef)

  const set = (field: keyof LotFormState) => (value: string) =>
    setForm((f) => ({ ...f, [field]: value }))

  const startEdit = (lot: EsppLotOut) => {
    keptDraft.current = form
    setEditingId(lot.id)
    const next: LotFormState = {
      purchase_date: lot.purchase_date,
      qualifying_date: lot.qualifying_date,
      shares: lot.shares,
      subscription_price: lot.subscription_price,
      purchase_fmv: lot.purchase_fmv,
      purchase_price: lot.purchase_price,
      sold_date: lot.sold_date ?? '',
      sold_price: lot.sold_price ?? '',
      notes: lot.notes ?? '',
    }
    setForm(next)
    feedback.begin(next)
    setError(null)
    feedback.reveal('#lot-purchase-date')
  }

  // Prefill-only, untouched-box guard (spec §6.4): typing a purchase date fills the subscription
  // price from the covering offering — editable, and an edit is never clobbered. NEVER the
  // qualifying date (2026-12-06 spec §2): rule H counts from the offering's first TRADING day,
  // which only the server knows, and a stored start that was not one makes any client guess the
  // one-day-early date the server refuses. A new lot sends the box blank and the server derives
  // the first qualifying day; the lot checks read it back as `derived_qualifying_date`.
  const onPurchaseDateChange = (value: string) => {
    setForm((f) => {
      const next = { ...f, purchase_date: value }
      if (editingId === null && value !== '') {
        const covering = coveringOffering(offerings, value)
        // No covering offering → no prefill (spec §6.4).
        if (covering !== null && f.subscription_price === '') {
          next.subscription_price = covering.subscription_price
        }
      }
      return next
    })
  }

  const submit = () => {
    if (busy) return
    // Canonicalized at the READ site, so the presence checks, the blank-vs-null branches
    // and both bodies below all see the one text the column will store — a submit reached
    // without a blur (type, then click Save) must not ship "$85.50" to a Decimal column.
    // Blank canonicalizes to blank, so every '' test downstream keeps its meaning exactly.
    //
    // EVERY figure on this form is { expressions: false }, by the app-wide kind rule: not
    // one of these columns is 2dp. shares is a Numeric(12,4) and all four prices are
    // Numeric(14,5), while the evaluator quantizes to 2dp — an evaluated "=1/8" would
    // commit 0.13 where 0.125 was meant. The boxes are kind="shares"/"plain" and refuse
    // "=" themselves; the belts agree, and the text travels verbatim for the server's 422
    // (TransactionsPanel's rule, one decimal place further out).
    const shares = canonicalAmount(form.shares.trim(), { expressions: false })
    const subscription = canonicalAmount(form.subscription_price.trim(), { expressions: false })
    const fmv = canonicalAmount(form.purchase_fmv.trim(), { expressions: false })
    // A NEW lot may leave the qualifying date blank: the server derives the first qualifying day
    // from the covering offering (2026-12-06 spec §2). An edit keeps the date it has — "blank =
    // derive" is the create contract only.
    const needsQualifying = editingId !== null
    if (!form.purchase_date || (needsQualifying && !form.qualifying_date) || !shares || !subscription || !fmv) {
      // An empty string reaches the API as `""` and 422s as an opaque decimal-parse error
      // (TransactionsPanel's Task 14 review M2 lesson).
      setError(
        needsQualifying
          ? 'Purchase date, qualifying date, shares, subscription and FMV are required'
          : 'Purchase date, shares, subscription and FMV are required',
      )
      feedback.reveal(!form.purchase_date ? '#lot-purchase-date'
        : needsQualifying && !form.qualifying_date ? '#lot-qualifying-date'
          : !shares ? '#lot-shares' : !subscription ? '#lot-subscription' : '#lot-fmv')
      return
    }
    if (form.qualifying_date !== '' && form.qualifying_date < form.purchase_date) {
      // The server's own sentence, and it is already date-phrased — it reads fine on
      // screen. Both boxes are <input type="date">, so these are ISO strings and a string
      // compare IS the date compare (no Date parsing, no timezone to get wrong).
      setError('qualifying_date must be on or after purchase_date')
      feedback.reveal('#lot-qualifying-date')
      return
    }
    const soldDate = form.sold_date.trim()
    const soldPrice = canonicalAmount(form.sold_price.trim(), { expressions: false })
    if ((soldDate === '') !== (soldPrice === '')) {
      // The server's own sentence, one vocabulary — its 422 is the backstop, this is the
      // round trip saved (BracketsEditor's rule).
      setError('sold_date and sold_price must be set together')
      feedback.reveal(soldDate === '' ? '#lot-sold-date' : '#lot-sold-price')
      return
    }
    const price = canonicalAmount(form.purchase_price.trim(), { expressions: false })
    const notes = form.notes.trim() || null
    setBusy(true)
    setError(null)
    let request: Promise<EsppLotOut>
    if (editingId !== null) {
      // The two dates travel only when they CHANGED (2026-12-06 spec §2): the server re-checks the
      // qualifying date whenever a body carries either, so a stored early date must never block an
      // edit to the shares or the notes. Every other column still travels on every save.
      const stored = data.lots.find((lot) => lot.id === editingId)
      const body: EsppLotUpdate = {
        ...(stored?.purchase_date === form.purchase_date ? {} : { purchase_date: form.purchase_date }),
        ...(stored?.qualifying_date === form.qualifying_date ? {} : { qualifying_date: form.qualifying_date }),
        shares,
        subscription_price: subscription,
        purchase_fmv: fmv,
        // Blank means "derive it". On PATCH that is an explicit null: the one null the
        // server does NOT treat as a no-op — it re-derives the plan-discount price, rounded up
        // to the cent, from the merged row (Task 3 ratification).
        purchase_price: price === '' ? null : price,
        // Both or neither; both null CLEARS a disposition (nullable columns).
        sold_date: soldDate === '' ? null : soldDate,
        sold_price: soldPrice === '' ? null : soldPrice,
        notes,
      }
      request = updateLot(editingId, body)
    } else {
      const body: EsppLotCreate = {
        purchase_date: form.purchase_date,
        shares,
        subscription_price: subscription,
        purchase_fmv: fmv,
        notes,
      }
      // OMITTED when blank: the server derives the first qualifying day (2026-12-06 spec §2).
      if (form.qualifying_date !== '') body.qualifying_date = form.qualifying_date
      // OMITTED, not null: `purchase_price: null` would also derive the default, but the
      // create body simply never mentions a column the server owns.
      if (price !== '') body.purchase_price = price
      if (soldDate !== '') {
        body.sold_date = soldDate
        body.sold_price = soldPrice
      }
      request = createLot(body)
    }
    void saveState.run(() => request.then((saved) => {
      // Focus before resetting: an AmountInput blur must commit into the old form.
      if (editingId !== null) feedback.focusRow(editingId)
      else document.getElementById('lot-purchase-date')?.focus()
      setForm(editingId === null ? EMPTY_LOT : keptDraft.current)
      feedback.saved(EMPTY_LOT, saved?.id ?? editingId, true)
      setEditingId(null)
      return current.current.onChanged()
    })).finally(() => setBusy(false))
  }

  const remove = (lot: EsppLotOut) => {
    if (busy) return
    setBusy(true)
    void deleteWithUndo({
      name: `the lot purchased ${formatDate(lot.purchase_date)}`,
      row: feedback.row(lot.id),
      request: () => deleteLot(lot.id),
      onDeleted: () => {
        if (current.current.editingId === lot.id) {
          setEditingId(null)
          setForm(EMPTY_LOT)
          feedback.begin(EMPTY_LOT)
        }
        return current.current.onChanged()
      },
      onRestored: () => current.current.onChanged(),
      restoredRow: () => feedback.row(lot.id),
      focusAfter: () => data.lots.length === 1 ? slotRef.current : feedback.focusAfterDelete(lot.id)(),
    }).finally(() => setBusy(false))
  }

  return (
    <section className="card">
      <h2 className="eyebrow">
        Lots
        <InfoHint text="Each semi-annual purchase: cost, value at the current quote (or its sale price), gain, and the qualifying-date countdown." />
      </h2>
      {/* The quote the whole table was priced against. The date is rendered, not judged:
          freshness math on an instant flags a Friday bar early on Monday (Plan 4's
          "the UI compares dates only" note), and the lots table has no staleness rule of
          its own to enforce. */}
      {data.espp_ticker === null ? (
        <p className="drill-hint">
          No ESPP ticker configured — set the espp_ticker setting to price these lots.
        </p>
      ) : data.current_price === null ? (
        <p className="drill-hint">
          {`${data.espp_ticker} — no live quote; market values are unavailable.`}
        </p>
      ) : (
        <p className="drill-hint">
          {`${data.espp_ticker} · ${formatCurrency(data.current_price)} · as of ${formatDate(
            data.quoted_at,
          )}`}
        </p>
      )}
      {/* One sentence about the TABLE; the two rules about the FORM sit under the boxes they
          govern (2026-09-13 polish spec §14; audit C6). */}
      <p className="drill-hint">
        A sold lot is measured against its sale price; every other row against the quote above.
      </p>
      {/* Above the form: the fixes are for rows already stored, not the row being typed.
          A chip appears only when it would change something (spec decisions 4–6): a later
          date, or a close more than half a cent from the stored FMV. A price warning has no
          chip — lots carry no suggested price, and Form 3922 is the authority. */}
      {checkedLots.length > 0 && (
        <ul className="espp-checks espp-warning" aria-label="Lot checks">
          {checkedLots.map((lot) => {
            const day = formatDate(lot.purchase_date)
            const derived = lot.derived_qualifying_date ?? null
            const close = lot.suggested_fmv ?? null
            const reload = () => Promise.resolve(current.current.onChanged())
            return (
              <li key={lot.id}>
                {`${day} lot: ${(lot.warnings ?? []).join(' · ')} `}
                {derived !== null && derived > lot.qualifying_date && (
                  <BusyButton
                    type="button"
                    className="button"
                    aria-label={`Use ${formatDate(derived)} as the qualifying date of the ${day} lot`}
                    busy={fix.pending === `q${lot.id}`}
                    inert={quietFix(`q${lot.id}`)}
                    onClick={() =>
                      fix.run({
                        key: `q${lot.id}`,
                        request: () => updateLotLogged(lot.id, { qualifying_date: derived }),
                        reload,
                        done: `Set the ${day} lot's qualifying date to ${formatDate(derived)}`,
                        undone: `Restored the ${day} lot's qualifying date`,
                      })
                    }
                  >
                    {`Use ${formatDate(derived)}`}
                  </BusyButton>
                )}
                {close !== null && differsByMoreThanHalfCent(close, lot.purchase_fmv) && (
                  <BusyButton
                    type="button"
                    className="button"
                    aria-label={`Use close ${close} as the FMV of the ${day} lot`}
                    busy={fix.pending === `f${lot.id}`}
                    inert={quietFix(`f${lot.id}`)}
                    onClick={() =>
                      fix.run({
                        key: `f${lot.id}`,
                        request: () => updateLotLogged(lot.id, { purchase_fmv: close }),
                        reload,
                        done: `Set the ${day} lot's FMV to ${close}`,
                        undone: `Restored the ${day} lot's FMV`,
                      })
                    }
                  >
                    Use close
                  </BusyButton>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {data.lots.length === 0 && <p className="empty-note">No lots yet.</p>}
      {/* The scroller renders before its first row: useScrollEdges reads the ref ONCE, at
          mount, so a wrapper that only appears with the first row would never arm (lead note,
          2026-09-13). Empty, it is a zero-height `overflow-x: auto` box. */}
      <div className="espp-scroll" ref={scrollRef}>
        {data.lots.length > 0 && (
          <table className="data-table">
            <thead>
              <tr>
                {/* Sticky left; the actions cell sticky right (panels.css, spec §7). */}
                <th className="col-identity">Purchased</th>
                <th className="num">Shares</th>
                <th className="num">Subscription</th>
                <th className="num">FMV</th>
                <th className="num">Paid</th>
                <th className="num">
                  Purchase cost
                  <InfoHint text={PURCHASE_COST_HINT} />
                </th>
                <th className="num">Price</th>
                <th className="num">Market value</th>
                <th className="num">Gain</th>
                <th className="num">Gain %</th>
                <th>Disposition</th>
                <th>Notes</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.lots.map((lot) => (
                <Fragment key={lot.id}>
                <tr
                  data-lot-id={lot.id} aria-current={editingId === lot.id ? true : undefined}
                  // The chart cards address rows by id (spec §5.6) — the scroll target and the ring.
                  id={`lot-row-${lot.id}`}
                  className={
                    [lot.id === editingId ? 'is-editing' : '', lot.id === highlightId ? 'is-highlighted' : '']
                      .filter(Boolean)
                      .join(' ') || undefined
                  }
                >
                  <td className="col-identity">
                    <button type="button" className="row-toggle lot-toggle" aria-expanded={expandedLot === lot.id}
                      aria-label={`Lot details for ${formatDate(lot.purchase_date)}`}
                      onClick={() => setExpandedLot(expandedLot === lot.id ? null : lot.id)}>
                      {formatDate(lot.purchase_date)}
                    </button>
                  </td>
                  <td className="num">{formatShares(lot.shares)}</td>
                  <td className="num">{formatCurrency(lot.subscription_price)}</td>
                  <td className="num">{formatCurrency(lot.purchase_fmv)}</td>
                  <td className="num">{formatCurrency(lot.purchase_price)}</td>
                  <td className="num">{formatCurrency(lot.cost_basis)}</td>
                  {/* A sold row was measured against its SOLD price — showing the live
                      quote next to a realized gain would describe a different trade. */}
                  <td className="num">
                    {formatCurrency(lot.is_sold ? lot.sold_price : data.current_price)}
                  </td>
                  <td className="num">{formatCurrency(lot.market_value)}</td>
                  <td className="num">{formatCurrency(lot.gain_amount)}</td>
                  <td className="num">{formatPct(lot.gain_pct)}</td>
                  <td className="disposition">
                    <span className="badge">{disposition(lot)}</span>
                    {lot.sold_date && (
                      <span className="drill-hint"> {formatDate(lot.sold_date)}</span>
                    )}
                  </td>
                  {/* The cell ellipsises a long note (EsppPage.css), so the full text is
                      the hover title — `undefined`, never null, or React would render a
                      literal title="null" on every unnoted row. */}
                  <td className="espp-notes-cell" title={lot.notes ?? undefined}>
                    {lot.notes ?? ''}
                  </td>
                  {/* Edit on hover / focus; Model sale → (unsold lots) and Delete in the row's menu
                      (2026-12-16 secondary tabs UX spec §3.4). */}
                  <td className="row-actions">
                    <RowActions
                      name={`lot from ${formatDate(lot.purchase_date)}`}
                      locked={busy}
                      primary={
                        <BusyButton
                          type="button"
                          className="button"
                          aria-label={`Edit lot from ${formatDate(lot.purchase_date)}`}
                          data-edit inert={busy} onClick={() => startEdit(lot)}
                        >
                          Edit
                        </BusyButton>
                      }
                      danger={
                        <BusyButton
                          type="button"
                          className="button"
                          aria-label={`Delete lot from ${formatDate(lot.purchase_date)}`}
                          disabled={busy}
                          data-delete onClick={() => remove(lot)}
                        >
                          Delete
                        </BusyButton>
                      }
                    >
                      {/* UNSOLD rows only: the what-if card models a PROSPECTIVE sale, and a
                          lot that already has a sold date 409s there (api/taxes.py). The link
                          wears .button, a menu item like its neighbour rather than body text. An
                          espp entry in the sandbox grammar (2026-09-03 planning-sandboxes spec §6)
                          — no price, so the card prefills this table's own quote; the legacy
                          `?whatif-lot=` still works as an alias. */}
                      {!lot.is_sold && (
                        <Link className="button" to={`/taxes?whatif=${encodeURIComponent(`espp:${lot.id}`)}`}>
                          Model sale →
                        </Link>
                      )}
                    </RowActions>
                  </td>
                </tr>
                {expandedLot === lot.id && <tr><td colSpan={13} className="lot-more">
                  <div className="lot-summary">
                    <div className="lot-milestones">
                      <span>Offering<b>{coveringOffering(offerings, lot.purchase_date) ? formatDate(coveringOffering(offerings, lot.purchase_date)?.offering_start) : 'Unknown'}</b></span>
                      <span>Purchased<b>{formatDate(lot.purchase_date)}</b></span>
                      <span data-upcoming={lot.qualifying_date > todayIso() || undefined}>Qualifying date<b>{formatDate(lot.qualifying_date)}</b></span>
                    </div>
                    <dl>
                      <div><dt>Cost basis</dt><dd>{formatCurrency(lot.cost_basis)}</dd></div>
                      <div><dt>{lot.is_sold ? 'Sale proceeds' : 'Market value'}</dt><dd>{formatCurrency(lot.market_value)}</dd></div>
                      <div><dt>{lot.is_sold ? 'Realized gain' : 'Unrealized gain'}</dt><dd>{formatCurrency(lot.gain_amount)}</dd></div>
                      <div><dt>Purchase price</dt><dd>{formatCurrency(lot.purchase_price)}</dd></div>
                    </dl>
                    <strong>{disposition(lot)}</strong>{lot.sold_date && ` · ${formatDate(lot.sold_date)} at ${formatCurrency(lot.sold_price)}`}
                    {lot.notes && <p>{lot.notes}</p>}
                  </div>
                </td></tr>}
                </Fragment>
              ))}
            </tbody>
            {/* The server's totals (2026-09-07 spec §4.3), never summed here. Absent on a
                pre-batch snapshot, so the footer simply waits for the mount's fetch. */}
            {data.totals !== undefined && (
              <tfoot>
                <tr className="espp-totals">
                  <td className="col-identity">Held</td>
                  <td className="num">{formatShares(data.totals.held.shares)}</td>
                  <td />
                  <td />
                  <td />
                  <td className="num">{formatCurrency(data.totals.held.cost_basis)}</td>
                  <td />
                  <td className="num">{formatCurrency(data.totals.held.market_value)}</td>
                  <td className="num">{formatCurrency(data.totals.held.gain_amount)}</td>
                  <td className="num">{formatPct(data.totals.held.gain_pct)}</td>
                  <td className="disposition">{`${data.totals.held.lots} held`}</td>
                  <td />
                  <td />
                </tr>
                {data.totals.sold.lots > 0 && (
                  <tr className="espp-totals">
                    <td className="col-identity">Sold</td>
                    <td className="num">{formatShares(data.totals.sold.shares)}</td>
                    <td />
                    <td />
                    <td />
                    <td className="num">{formatCurrency(data.totals.sold.cost_basis)}</td>
                    <td />
                    {/* Market value's column: for a sold lot that IS its proceeds. */}
                    <td className="num">{formatCurrency(data.totals.sold.proceeds)}</td>
                    <td className="num">{formatCurrency(data.totals.sold.gain_amount)}</td>
                    <td />
                    <td className="disposition">{`${data.totals.sold.lots} sold`}</td>
                    <td />
                    <td />
                  </tr>
                )}
              </tfoot>
            )}
          </table>
        )}
      </div>
      <FormAddSlot inset={editor} label="+ Add Lot" draftKept={editingId === null && feedback.dirty}
        onOpen={() => revealEditor(editorRef.current, '#lot-purchase-date')} />
      <Dialog {...dialogProps}>
        <form
          hidden={!shown}
          ref={editorRef}
          onChangeCapture={() => { setError(null); saveState.clearError() }}
          className="form-inset espp-dialog-form espp-form espp-lot-form"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <label>
            Purchase date
            <input
              // The form's first entry field, so the save-success path can hand the caret
              // back to it by id (spec §5.1's focus-return).
              id="lot-purchase-date"
              className="field-input"
              type="date"
              value={form.purchase_date}
              onChange={(e) => onPurchaseDateChange(e.target.value)}
            />
          </label>
          {/* A box with its own note (the Purchase price field's shape below): the note lives
              OUTSIDE the label, because a label's text is the box's accessible name. */}
          <div className="espp-field">
            <label>
              Qualifying date
              <input
                id="lot-qualifying-date"
                className="field-input"
                type="date"
                value={form.qualifying_date}
                onChange={(e) => set('qualifying_date')(e.target.value)}
              />
            </label>
            <span className="espp-field-note">
              On a new lot, leave it blank and the server sets the first qualifying day: the day after
              the later of 2 years from the offering&apos;s first trading day and 1 year from the
              purchase.
            </span>
          </div>
          {/* The figure boxes are AmountInputs: select-all on focus, canonical on blur. No
              data-entry-scope on this form — it is one lot row, so Enter stays the browser's
              own implicit submit.
              NOT ONE of them is kind="money", by the app-wide scale rule: the four prices are
              Numeric(14,5), so a "$41.23" echo over a stored 41.23265 would be a lie and the
              2dp "=" evaluator would coarsen the column. kind="plain" shows the text verbatim
              and refuses "=" (submit's belts agree). Shares is the 4dp count. */}
          <label>
            Shares
            <AmountInput id="lot-shares" kind="shares" value={form.shares} onValueChange={set('shares')} />
          </label>
          <label>
            Subscription
            <AmountInput
              id="lot-subscription"
              kind="plain"
              value={form.subscription_price}
              onValueChange={set('subscription_price')}
            />
          </label>
          <label>
            FMV
            <AmountInput
              id="lot-fmv"
              kind="plain"
              value={form.purchase_fmv}
              onValueChange={set('purchase_fmv')}
            />
          </label>
          {/* A box with its own note (the form grammar's div.form-field + .form-field-note shape):
              the note lives OUTSIDE the label, because a label's text is the box's accessible name. */}
          <div className="espp-field">
            <label>
              Purchase price
              <AmountInput
                kind="plain"
                value={form.purchase_price}
                onValueChange={set('purchase_price')}
              />
            </label>
            <span className="espp-field-note">
              Leave the purchase price blank and the server derives it from the lower of
              subscription price and purchase FMV, less the plan discount, rounded up to the cent
              (Settings → Plan assumptions).
            </span>
          </div>
          {/* The two boxes that travel together share one note. */}
          <div className="espp-sold-pair">
            <label>
              Sold date
              <input
                id="lot-sold-date"
                className="field-input"
                type="date"
                value={form.sold_date}
                onChange={(e) => set('sold_date')(e.target.value)}
              />
            </label>
            <label>
              Sold price
              <AmountInput id="lot-sold-price" kind="plain" value={form.sold_price} onValueChange={set('sold_price')} />
            </label>
            <span className="espp-field-note">
              Sold date and sold price travel together: set both to realize a lot, clear both to
              un-sell it.
            </span>
          </div>
          <label className="span-2">
            Notes
            <input
              className="field-input"
              value={form.notes}
              onChange={(e) => set('notes')(e.target.value)}
            />
          </label>
          <div className="espp-form-actions form-inset-foot">
            <SaveButton type="submit" className="button button-primary" state={saveState} inert={busy && saveState.status !== 'saving'}>
              {editingId !== null ? 'Save lot' : 'Add lot'}
            </SaveButton>

            {editingId !== null && (
              <BusyButton
                type="button"
                className="button"
                aria-label="Cancel the lot edit"
                 onClick={cancelEdit}
                inert={busy}
              >
                Cancel
              </BusyButton>
            )}
            <FormInsetClose inset={editor} what="new lot" />
            <FormInsetDiscard inset={editor} what="new lot" draft={editingId === null && feedback.dirty}
              onDiscard={() => { setForm(EMPTY_LOT); feedback.begin(EMPTY_LOT); setError(null) }} />
            <SaveStatus state={saveState} />
            <FeedBanner error={error} />
          </div>
        </form>
      </Dialog>
    </section>
  )
}

// ── Offerings ───────────────────────────────────────────────────────────────────────────

interface OfferingFormState {
  offering_start: string
  subscription_price: string
  notes: string
}

const EMPTY_OFFERING: OfferingFormState = { offering_start: '', subscription_price: '', notes: '' }

/**
 * The offerings: one row per offering, keyed on its FIRST TRADING DAY — the grant date whose close
 * is the subscription price (2026-12-06 spec §3). Each purchase is priced from the offering
 * covering its purchase date. Coverage is display-only client math — "→ the next offering" or
 * "through start + 24 mo" (approximate for an off-cycle hire-month enrollment, which ends at its
 * 4th purchase; spec "Plan mechanics").
 */
function OfferingsPanel({
  offerings,
  bars,
  onChanged,
  goTo,
  initialForm,
}: {
  offerings: EsppOfferingOut[]
  // Employer daily closes for the "use close" chip; empty when the ticker/bars are absent.
  bars: PricePoint[]
  onChanged: () => void | Promise<void>
  /** The page's view switch — the empty note's door into the Purchase model view (spec §14). */
  goTo: (section: EsppSection) => void
  /** "Add reset offering" from the Summary banner (2026-12-06 spec §5): the form opens on these
   *  values through a keyed remount (the page's `offeringSeed`). Unsaved until Add offering. */
  initialForm?: OfferingFormState
}) {
  const [form, setForm] = useState<OfferingFormState>(() => initialForm ?? EMPTY_OFFERING)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { formRef: editorRef, state: saveState, ...feedback } = useRecordFeedback(form, offerings, 'data-offering-id', EMPTY_OFFERING)
  const current = useLatest({ onChanged, editingId })
  const deleteWithUndo = useDeleteWithUndo()
  // The server's first-trading-day checks (2026-12-06 spec §3); absent on a pre-batch payload.
  const fix = useLoggedFix()
  const checkedOfferings = offerings.filter((offering) => (offering.warnings ?? []).length > 0)
  const quietFix = (key: string) => busy || (fix.pending !== null && fix.pending !== key)
  const keptDraft = useRef(EMPTY_OFFERING)
  const cancelEdit = () => {
    if (busy) return
    feedback.focusRow(editingId)
    setEditingId(null)
    setForm(keptDraft.current)
    feedback.begin(EMPTY_OFFERING)
    setError(null)
  }
  const editor = useFormDialog({
    id: 'espp:offering', formRef: editorRef, editing: editingId !== null, status: saveState.status,
    dirty: feedback.dirty, onCancelEdit: cancelEdit, focusOnOpen: '#offering-start',
    title: editingId === null ? 'Add Offering' : 'Edit Offering', size: 'm',
    subtitle: editingId === null ? undefined : formatDate(offerings.find(row => row.id === editingId)?.offering_start),
    initiallyOpen: initialForm !== undefined,
  })
  const { dialogProps, shown, slotRef } = editor
  const panel = useDetailPanel()
  useEscapeCancel(editorRef, cancelEdit, !panel && editingId !== null && !busy)
  // A seeded mount reveals the form and focuses its first box once its view is showing — DOM
  // calls only, no state (ProfilesPanel's seeded mount). `visible` is the wait: the seed and the
  // view switch can land in different commits, and a hidden box takes no focus. Two frames: the
  // switch's own scroll restore (useLocalSections) runs on the first, and the reveal must land
  // after it. The ref is written in the frame callback, so a StrictMode re-run still reveals.
  const visible = useLocalSectionVisible()
  const revealedSeed = useRef(false)
  useEffect(() => {
    if (initialForm === undefined || !visible || revealedSeed.current) return
    let inner = 0
    const outer = nextFrame(() => {
      inner = nextFrame(() => {
        revealedSeed.current = true
        revealEditor(editorRef.current, '#offering-start')
      })
    })
    return () => {
      cancelFrame(outer)
      cancelFrame(inner)
    }
  }, [initialForm, visible, editorRef])

  const set = (field: keyof OfferingFormState) => (value: string) =>
    setForm((f) => ({ ...f, [field]: value }))

  // The first stored close ON OR AFTER the typed start, at most 10 days on (2026-12-06 spec §3):
  // the grant date is the offering's first trading day, so a start typed on a weekend or a
  // holiday is offered the next session. Never auto-applied (house suggestion posture).
  const closeBar = (() => {
    if (!form.offering_start) return null
    const last = addDays(form.offering_start, 10)
    return bars.find((bar) => bar.d >= form.offering_start && bar.d <= last) ?? null
  })()

  const startEdit = (offering: EsppOfferingOut) => {
    keptDraft.current = form
    setEditingId(offering.id)
    const next: OfferingFormState = {
      offering_start: offering.offering_start,
      subscription_price: offering.subscription_price,
      notes: offering.notes ?? '',
    }
    setForm(next)
    feedback.begin(next)
    setError(null)
    feedback.reveal('#offering-start')
  }

  const submit = () => {
    if (busy) return
    // Canonical at the READ site (LotsPanel's rule). kind="plain": the column is 5dp, so
    // no "=" and no 2dp echo may touch it.
    const price = canonicalAmount(form.subscription_price.trim(), { expressions: false })
    if (!form.offering_start || !price) {
      setError('Offering start and subscription price are required')
      feedback.reveal(!form.offering_start ? '#offering-start' : '#offering-price')
      return
    }
    setBusy(true)
    setError(null)
    const body: EsppOfferingCreate = {
      offering_start: form.offering_start,
      subscription_price: price,
      notes: form.notes.trim() || null,
    }
    const request = editingId !== null ? updateOffering(editingId, body) : createOffering(body)
    void saveState.run(() => request.then((saved) => {
      // Focus before resetting: an AmountInput blur must commit into the old form.
      if (editingId !== null) feedback.focusRow(editingId)
      else document.getElementById('offering-start')?.focus()
      setForm(editingId === null ? EMPTY_OFFERING : keptDraft.current)
      feedback.saved(EMPTY_OFFERING, saved?.id ?? editingId, true)
      setEditingId(null)
      return current.current.onChanged()
    })).finally(() => setBusy(false))
  }

  const remove = (offering: EsppOfferingOut) => {
    if (busy) return
    setBusy(true)
    void deleteWithUndo({
      name: `the offering starting ${formatDate(offering.offering_start)}`,
      row: feedback.row(offering.id),
      request: () => deleteOffering(offering.id),
      onDeleted: () => {
        if (current.current.editingId === offering.id) {
          setEditingId(null)
          setForm(EMPTY_OFFERING)
          feedback.begin(EMPTY_OFFERING)
        }
        return current.current.onChanged()
      },
      onRestored: () => current.current.onChanged(),
      restoredRow: () => feedback.row(offering.id),
      focusAfter: () => offerings.length === 1 ? slotRef.current : feedback.focusAfterDelete(offering.id)(),
    }).finally(() => setBusy(false))
  }

  const coverage = (offering: EsppOfferingOut, index: number): string => {
    const next = offerings[index + 1]
    if (next) return `→ ${formatDate(next.offering_start)}`
    return `through ${formatDate(anniversary(offering.offering_start, 2))}`
  }

  return (
    <section className="card">
      <h2 className="eyebrow">
        Subscription offerings
        <InfoHint text="Each offering fixes your subscription price at the close of its first trading day, for up to two years (four purchases). Each purchase is priced from the offering covering its purchase date; a reset is just a new row." />
      </h2>
      <p className="drill-hint">
        Offering start = the offering&apos;s first trading day (not the enrollment window). Each
        purchase is priced from the offering covering its purchase date.
      </p>
      {/* The stored rows' checks sit above the form, like the lots' (spec decisions 4, 13). */}
      {checkedOfferings.length > 0 && (
        <ul className="espp-checks espp-warning" aria-label="Offering checks">
          {checkedOfferings.map((offering) => {
            const start = formatDate(offering.offering_start)
            const day = offering.suggested_start ?? null
            const price = offering.suggested_price ?? null
            const reload = () => Promise.resolve(current.current.onChanged())
            return (
              <li key={offering.id}>
                {`${start} offering: ${(offering.warnings ?? []).join(' · ')} `}
                {day !== null && day !== offering.offering_start && (
                  <BusyButton
                    type="button"
                    className="button"
                    aria-label={`Use ${formatDate(day)} as the start of the ${start} offering`}
                    busy={fix.pending === `s${offering.id}`}
                    inert={quietFix(`s${offering.id}`)}
                    onClick={() =>
                      fix.run({
                        key: `s${offering.id}`,
                        request: () => updateOfferingLogged(offering.id, { offering_start: day }),
                        reload,
                        done: `Moved the ${start} offering to ${formatDate(day)}`,
                        undone: `Restored the ${start} offering's start`,
                      })
                    }
                  >
                    {`Use ${formatDate(day)}`}
                  </BusyButton>
                )}
                {price !== null && differsByMoreThanHalfCent(price, offering.subscription_price) && (
                  <BusyButton
                    type="button"
                    className="button"
                    aria-label={`Use ${price} as the subscription price of the ${start} offering`}
                    busy={fix.pending === `p${offering.id}`}
                    inert={quietFix(`p${offering.id}`)}
                    onClick={() =>
                      fix.run({
                        key: `p${offering.id}`,
                        request: () => updateOfferingLogged(offering.id, { subscription_price: price }),
                        reload,
                        done: `Set the ${start} offering's subscription price to ${price}`,
                        undone: `Restored the ${start} offering's subscription price`,
                      })
                    }
                  >
                    {`Use ${price}`}
                  </BusyButton>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {offerings.length === 0 ? (
        <p className="empty-note">
          No offerings yet — add each offering&apos;s first trading day and its close to drive the
          Purchase model view.{' '}
          <button type="button" className="button" onClick={() => goTo('purchase')}>
            Open Purchase model
          </button>
        </p>
      ) : (
        <div className="espp-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Start</th>
                <th className="num">Subscription price</th>
                <th>Coverage</th>
                <th>Notes</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {offerings.map((offering, index) => (
                <tr
                  key={offering.id} data-offering-id={offering.id} aria-current={editingId === offering.id ? true : undefined}
                  className={offering.id === editingId ? 'is-editing' : undefined}
                >
                  <td>{formatDate(offering.offering_start)}</td>
                  {/* 5dp column — verbatim, never a 2dp currency echo. */}
                  <td className="num">{offering.subscription_price}</td>
                  <td>{coverage(offering, index)}</td>
                  <td className="espp-notes-cell" title={offering.notes ?? undefined}>
                    {offering.notes ?? ''}
                  </td>
                  {/* Edit on hover / focus, Delete in the row's menu (2026-12-16 secondary tabs UX
                      spec §3.4). */}
                  <td className="row-actions">
                    <RowActions
                      name={`offering from ${formatDate(offering.offering_start)}`}
                      locked={busy}
                      primary={
                        <BusyButton
                          type="button"
                          className="button"
                          aria-label={`Edit offering from ${formatDate(offering.offering_start)}`}
                          data-edit inert={busy} onClick={() => startEdit(offering)}
                        >
                          Edit
                        </BusyButton>
                      }
                      danger={
                        <BusyButton
                          type="button"
                          className="button"
                          aria-label={`Delete offering from ${formatDate(offering.offering_start)}`}
                          disabled={busy}
                          data-delete onClick={() => remove(offering)}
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
      <FormAddSlot inset={editor} label="+ Add Offering" draftKept={editingId === null && feedback.dirty}
        onOpen={() => revealEditor(editorRef.current, '#offering-start')} />
      <Dialog {...dialogProps}>
        <form
          hidden={!shown}
          ref={editorRef}
          onChangeCapture={() => { setError(null); saveState.clearError() }}
          className="form-inset espp-dialog-form espp-form espp-knobs"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <label>
            Offering start
            <input
              // The form's first entry field, so the save-success path can hand the caret
              // back to it by id (spec §5.1's focus-return).
              id="offering-start"
              className="field-input"
              type="date"
              value={form.offering_start}
              onChange={(e) => set('offering_start')(e.target.value)}
            />
          </label>
          <label>
            Subscription price
            {/* Numeric(14,5) like every other price on this page: kind="plain", so the stored
                5dp text stands verbatim and no 2dp "=" evaluator can coarsen it. */}
            <AmountInput
              id="offering-price"
              kind="plain"
              value={form.subscription_price}
              onValueChange={set('subscription_price')}
            />
          </label>
          {/* "Offering notes", not the column's bare "Notes": the lots form one section up
              the page has a Notes box of its own, and two fields sharing one accessible name
              leave a screen reader's field list ambiguous. */}
          <label className="span-2">
            Offering notes
            <input
              className="field-input"
              value={form.notes}
              onChange={(e) => set('notes')(e.target.value)}
            />
          </label>
        {closeBar !== null && (
          <p className="drill-hint" role="status">
            {`first trading day close, ${formatDate(closeBar.d)}: ${closeBar.c} `}
            {closeBar.d === form.offering_start ? (
              <button
                type="button"
                className="button"
                aria-label={`Use the ${formatDate(closeBar.d)} close as the subscription price`}
                onClick={() => set('subscription_price')(closeBar.c)}
              >
                Use
              </button>
            ) : (
              // The typed day was not a trading day: the chip names the day it would move the
              // start to, and sets both boxes (spec decision 13).
              <button
                type="button"
                className="button"
                aria-label={`Use ${formatDate(closeBar.d)} as the offering start and its close as the subscription price`}
                onClick={() =>
                  setForm((f) => ({ ...f, offering_start: closeBar.d, subscription_price: closeBar.c }))
                }
              >
                {`Use ${formatDate(closeBar.d)}`}
              </button>
            )}
          </p>
        )}
          <div className="espp-form-actions form-inset-foot">
            <SaveButton type="submit" className="button button-primary" state={saveState} inert={busy && saveState.status !== 'saving'}>
              {editingId !== null ? 'Save offering' : 'Add offering'}
            </SaveButton>

            {editingId !== null && (
              <BusyButton
                type="button"
                className="button"
                aria-label="Cancel the offering edit"
                 onClick={cancelEdit}
                inert={busy}
              >
                Cancel
              </BusyButton>
            )}
            <FormInsetClose inset={editor} what="new offering" />
            <FormInsetDiscard inset={editor} what="new offering" draft={editingId === null && feedback.dirty}
              onDiscard={() => { setForm(EMPTY_OFFERING); feedback.begin(EMPTY_OFFERING); setError(null) }} />
            <SaveStatus state={saveState} />
            <FeedBanner error={error} />
          </div>
        </form>
      </Dialog>
    </section>
  )
}

// ── Modeler ─────────────────────────────────────────────────────────────────────────────

interface Knobs {
  subscription: string
  fmv: string
  carry: string
}

// Sparse per-row edits keyed by row identity; only touched cells live here, so a refetch
// updates every untouched cell while typed text survives.
type RowEdits = Record<string, { base?: string; additional?: string; pct?: string }>

// A stored row is its id; a derived one has no id yet, and its label is what the POST that
// materializes it will carry — so the label is the only identity it can have.
function rowKey(row: EsppModelerPeriod): string {
  return row.id !== null ? `p${row.id}` : `d${row.label}`
}

// Where each purchase's FMV came from (2026-12-06 spec §6): the FMV column's sub-line…
const FMV_ROW_WORDS: Record<EsppFmvSource, string> = {
  lot: 'recorded lot',
  close: 'purchase-day close',
  override: 'your FMV',
  quote: 'latest quote',
}
// …and the provenance line's clauses ("quote" is dated there, so it is spelled at the call).
const FMV_LINE_WORDS: Record<Exclude<EsppFmvSource, 'quote'>, string> = {
  lot: 'recorded purchases',
  close: 'purchase-day closes',
  override: 'your FMV',
}

// ONE provenance badge per row (2026-12-06 spec §6). A recorded purchase is the strongest claim,
// an illustrative repeat the weakest; "derived" stays for a slot-filler from a payload that
// predates the flags. A pre-batch row carries neither flag and keeps today's badge.
function provenanceBadge(row: EsppModelerPeriod): string | null {
  if (row.recorded === true) return 'recorded'
  if (row.illustrative === true) return 'illustrative'
  return row.stored ? null : 'derived'
}

function PeriodAllocation({ row }: { row: EsppModelerPeriod }) {
  if (row.contribution_known === false || row.available === null ||
    row.cost === null || row.refund === null || row.carry_forward_out === null) {
    return <p className="drill-hint">Contribution history unavailable</p>
  }
  const cash = [row.cost, row.refund, row.carry_forward_out].map(Number)
  const carry = row.contribution === null ? null : Math.round((Number(row.available) - Number(row.contribution)) * 100) / 100
  const total = Number(row.available)
  const allocation = total > 0 && cash.every(n => n >= 0) && Math.abs(total - cash.reduce((a, b) => a + b)) < .015
  return <>
    {carry !== null && <span className="period-carry">Prior carry · {formatCurrency(carry)}</span>}
    {allocation && <div className="allocation-strip" aria-hidden="true">{cash.map((v, i) =>
      <span key={i} style={{ flexGrow: v, background: `var(--chart-${i + 1})` }} />)}</div>}
  </>
}

// What the blank knobs resolved to — the provenance line under the form. Blank is the
// smart default here, so the user needs telling which default answered.
function sourceLine(data: EsppModelerOut): string {
  // An assumed reset (2026-12-06 spec §5) leads: it is the one subscription source the user
  // switched on. Otherwise the year-level summary, as before.
  const sub = data.periods.some((row) => row.subscription_source === 'assumed_reset')
    ? 'subscription from your offerings, then an assumed reset'
    : data.subscription_source === 'override'
      ? 'custom subscription price'
      : data.subscription_source === 'offering'
        ? 'subscription from your offerings'
        : data.subscription_source === 'mixed'
          ? 'subscription mixed — offerings where they cover, latest quote elsewhere'
          : `subscription from the latest ${data.espp_ticker ?? 'ESPP ticker'} quote`
  // Per purchase since 2026-12-06 spec §6: each row's source, in row order. A pre-batch payload
  // carries no row sources and keeps the year-level wording. The quote is dated only when one
  // priced something: a lot-only year answers quoted_at null and names no quote at all.
  const asOf = data.quoted_at ? ` (as of ${formatDate(data.quoted_at)})` : ''
  const sources = [
    ...new Set(data.periods.flatMap((row) => (row.fmv_source === undefined ? [] : [row.fmv_source]))),
  ]
  const fmv =
    sources.length > 0
      ? `FMV from ${sources
          .map((source) => (source === 'quote' ? `the latest quote${asOf}` : FMV_LINE_WORDS[source]))
          .join(', then ')}`
      : data.fmv_source === 'override'
        ? 'custom FMV'
        : `FMV from the latest quote${asOf}`
  return `${sub} · ${fmv}`
}

/**
 * The modeler as the periods EDITOR: every row the server modeled — stored ones and the
 * derived slot-fillers that fill the year out — with its base, additional payments and
 * contribution % editable in place. One primary saves the dirty rows (PATCH the stored,
 * POST the derived, which materializes them) and re-runs the chain.
 */
function ModelerCard({
  data,
  assumptionsDirty,
  knobs,
  onKnobChange,
  onRun,
  onYearSelect,
  onRowsSaved,
  onDirtyChange,
  assumeReset,
  onAssumeResetChange,
  periods,
  busy,
}: {
  data: EsppModelerOut | null
  assumptionsDirty: boolean
  knobs: Knobs
  onKnobChange: (update: (current: Knobs) => Knobs) => void
  onRun: () => void | Promise<void>
  onYearSelect: (year: number) => void
  onRowsSaved: () => void | Promise<void>
  /** The page-top $25k tile must not assert a figure this card is disclaiming. */
  onDirtyChange?: (dirty: boolean) => void
  /** "Assume a price reset" (2026-12-06 spec §5) — the page's run-time state, like the year. */
  assumeReset: boolean
  onAssumeResetChange: (value: boolean) => void
  /** The stored periods with their paycheck-rate checks (2026-12-06 spec §7); [] hides them. */
  periods: EsppPeriodOut[]
  busy: boolean
}) {
  const [edits, setEdits] = useState<RowEdits>({})
  const [layout, setLayout] = useState<'cards' | 'table'>('cards')
  const [period, setPeriod] = useState('')
  const currentPeriod = data?.periods.find(r => r.label === period)?.label ?? data?.periods[0]?.label
  const [sources, setSources] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [action, setAction] = useState<'save' | 'preview' | number | null>(null)
  const saving = action !== null
  const toast = useToast()
  const current = useLatest({ onRowsSaved, onRun })
  // A period not yet purchased whose stored rate differs from the paycheck's (2026-12-06 spec §7).
  // The paycheck's rate is one logged, undoable PATCH away; the election itself stays the user's.
  const fix = useLoggedFix()
  const rateChecks = periods.flatMap((period) =>
    period.rate_warning && period.profile_pct
      ? [{ period, warning: period.rate_warning, pct: period.profile_pct }]
      : [],
  )
  const saveButton = useRef<HTMLButtonElement>(null)
  const periodElement = (label: string) => Array.from(scrollRef.current?.querySelectorAll<HTMLElement>('[data-period-label]') ?? [])
    .find((element) => element.dataset.periodLabel === label) ?? null
  const focusPeriodField = (label: string, field: 'base' | 'additional' | 'pct') => {
    setPeriod(label)
    nextFrame(() => {
      const cell = periodElement(label)?.querySelector<HTMLElement>(`[data-period-field="${field}"]`)
      revealEditor(cell ?? null)
    })
  }
  const reloadRows = async () => {
    await current.current.onRowsSaved()
    // The refreshed rows must commit before a replaced stored/derived slot takes focus.
    await new Promise<void>((resolve) => nextFrame(resolve))
  }
  // The period table's edge cue (spec §7). The scroller lives behind a `data !== null` gate, so
  // on a COLD arrival at /espp?section=purchase the ref is still null when the effect first runs
  // — `active` is what re-runs it once the payload renders the table (2026-09-13 review round;
  // useScrollEdges' own note). The card's other three scrollers render unconditionally instead.
  const scrollRef = useRef<HTMLDivElement>(null)
  useScrollEdges(scrollRef, data !== null)

  // An UPDATER, never `{ ...knobs, field: value }`: React batches, and a keystroke built
  // from a stale props snapshot would resurrect the siblings it spread.
  const setKnob = (field: keyof Knobs) => (value: string) =>
    { setError(null); saveState.clearError(); onKnobChange((current) => ({ ...current, [field]: value })) }

  const editCell = (key: string, field: 'base' | 'additional' | 'pct') => (value: string) =>
    { setError(null); saveState.clearError(); setEdits((cur) => ({ ...cur, [key]: { ...cur[key], [field]: value } })) }

  // The DISPLAYED text per cell: the edit if one exists, else the payload value (pct at
  // human scale — "14", never "0.140000000").
  const cellValue = (row: EsppModelerPeriod, field: 'base' | 'additional' | 'pct'): string => {
    const edit = edits[rowKey(row)]?.[field]
    if (edit !== undefined) return edit
    if (field === 'base') return row.semi_annual_base
    if (field === 'additional') return row.additional_payments
    return shiftPoint(row.contribution_pct, 2)
  }

  const rowIsDirty = (row: EsppModelerPeriod): boolean => {
    const edit = edits[rowKey(row)]
    if (!edit) return false
    return (
      (edit.base !== undefined && canonicalAmount(edit.base.trim()) !== row.semi_annual_base) ||
      (edit.additional !== undefined &&
        canonicalAmount(edit.additional.trim()) !== row.additional_payments) ||
      (edit.pct !== undefined &&
        canonicalAmount(edit.pct.trim(), { expressions: false }) !==
        shiftPoint(row.contribution_pct, 2))
    )
  }

  const dirtyRows = (data?.periods ?? []).filter(rowIsDirty)

  // Reported from an effect rather than from every handler: an edit, a save's cleared
  // edits and a year switch's replaced periods all land on the same derived list
  // (InputsForm's onDirtyChange idiom; 2026-08-31 review round).
  const dirty = dirtyRows.length > 0
  const saveState = useSaveState({ dirty })
  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  const saveAndRecalculate = () => {
    if (busy || saving) return
    if (data === null || dirtyRows.length === 0) {
      // Nothing to write — the primary is still the way to re-run the chain with the knobs.
      setAction('preview')
      setError(null)
      saveState.clearError()
      // Never announce “Saved” for a preview. The page owns the modeler's fetch error.
      void Promise.resolve(current.current.onRun()).finally(() => setAction(null))
      return
    }
    // Validate every dirty row before ANY write (the wizard's validate-then-save order).
    for (const row of dirtyRows) {
      const base = canonicalAmount(cellValue(row, 'base').trim())
      const additional = canonicalAmount(cellValue(row, 'additional').trim() || '0')
      const pct = canonicalAmount(cellValue(row, 'pct').trim(), { expressions: false })
      if (
        !base ||
        !isAmount(base) ||
        !isAmount(additional) ||
        !pct ||
        !isAmount(pct, { expressions: false })
      ) {
        setError(`${row.label}: base, additional and contribution % must be numbers`)
        focusPeriodField(row.label, !base || !isAmount(base) ? 'base' : !isAmount(additional) ? 'additional' : 'pct')
        return
      }
      // The plan's range (2026-12-06 spec §7), on the box's own scale ("7" = 7%) and in the
      // server's 422 words, so the belt and the backstop say one sentence: 0 sits a period out,
      // else 1–25. A 0.5 typed for half a percent is refused here, not shifted into 0.005. Like
      // the server, only a rate that CHANGES meets it: a stored period an import left outside
      // the range goes back whole with a new base, its own rate unchanged.
      const unchanged = row.id !== null && compareDecimals(pct, shiftPoint(row.contribution_pct, 2)) === 0
      if (!unchanged && !isPlanRate(pct)) {
        setError(`${row.label}: ${ESPP_RATE_RANGE}`)
        focusPeriodField(row.label, 'pct')
        return
      }
    }
    setAction('save')
    setError(null)
    const requests = dirtyRows.map((row) => {
      // The FULL row on both verbs: the router validates the MERGED period. A
      // materialized derived row posts exactly what its cells display (spec §6.3).
      const body: EsppPeriodCreate = {
        label: row.label,
        period_start: row.period_start,
        period_end: row.period_end,
        semi_annual_base: canonicalAmount(cellValue(row, 'base').trim()),
        additional_payments: canonicalAmount(cellValue(row, 'additional').trim() || '0'),
        contribution_pct: shiftPoint(
          canonicalAmount(cellValue(row, 'pct').trim(), { expressions: false }),
          -2,
        ),
      }
      return row.id !== null ? updatePeriod(row.id, body) : createPeriod(body)
    })
    void saveState.run(() => Promise.all(requests)
      .then(async () => {
        setEdits({})
        await current.current.onRowsSaved()
      })
      .catch((err: unknown) => {
        setError(message(err, 'Save failed'))
        // RECONCILE, even though the save failed: Promise.all rejects on the FIRST failure
        // while its siblings keep going, so a derived row's POST may have materialized a
        // period the table still renders with `id: null` — and the next save would POST it
        // again into a 409 loop. The refetch brings every row that did land back `stored`,
        // with its real id.
        // `edits` is deliberately NOT cleared here: the failed rows keep their typed text
        // under `p{id}` so the retry writes what the user is still looking at, and the
        // orphaned `d{label}` key a succeeded derived row leaves behind is dead weight only
        // — that row now keys as `p{id}`, so `rowIsDirty` never reads it again.
        void current.current.onRowsSaved()
        throw err
      })).finally(() => setAction(null))
  }

  // Un-store a row: deleting the stored period hands the slot back to the derived planner,
  // which is exactly what "reset to the derived values" means here.
  //
  // Row motion (2026-12-09 dialog polish spec §9.1, D46): the stored row rolls up as the request goes
  // out, the rows below gliding up, and the derived row the reload puts in its slot grows in, the rows
  // below gliding back down, so nothing jumps. A refused reset unrolls the row back. The Undo swaps
  // the rows in place and keeps its flash: there is no gap there to close.
  const resetRow = (row: EsppModelerPeriod) => {
    if (row.id === null || busy || saving) return
    const element = periodElement(row.label)
    const collapse = element === null ? null : collapseOut(element)
    element?.setAttribute('data-leaving', '')
    setAction(row.id)
    setError(null)
    void deletePeriod(row.id).then(async ({ batchId }) => {
      setEdits((cur) => {
        const next = { ...cur }
        delete next[rowKey(row)]
        return next
      })
      armGrowIn(() => periodElement(row.label))
      await reloadRows()
      // Settles the collapse: a row the reload kept unrolls back; one it replaced has gone already.
      collapse?.restore()
      const derived = periodElement(row.label)
      derived?.removeAttribute('data-leaving')
      ;(derived?.querySelector<HTMLInputElement>('input') ?? saveButton.current)?.focus()
      toast.success(`Reset the ${row.label} purchase period`, batchId === null ? undefined : {
        action: { label: 'Undo', onAction: () => {
          void undoBatch(batchId).then(async () => {
            await reloadRows()
            const restored = periodElement(row.label)
            revealRow(restored)
            flashElement(restored)
            ;(restored?.querySelector<HTMLButtonElement>('[data-reset]') ?? saveButton.current)?.focus()
            toast.success(`Restored the ${row.label} purchase period`)
          }).catch((err: unknown) => {
            toast.error(errorDetail(err))
            saveButton.current?.focus()
          })
        } },
      })
    }).catch((err: unknown) => {
      element?.removeAttribute('data-leaving')
      collapse?.restore()
      toast.error(errorDetail(err))
    }).finally(() => setAction(null))
  }

  const working = busy || saving

  // The SERVER's discount, echoed with the chain it priced (spec §1.5) — the page never
  // re-derives it, and before the first echo the sentence stays generic rather than guessing.
  // `data.discount_pct == null` as well as `data === null`: a warm snapshot written before
  // this batch is a legal payload to paint from, and shiftPoint(undefined) would put
  // "a NaN% discount" on the card rather than falling back to the generic clause.
  const discountWords =
    data === null || data.discount_pct == null
      ? 'the plan discount'
      : `a ${Number(shiftPoint(data.discount_pct, 2))}% discount`

  return (
    <section className="espp-model" data-entry-scope="">
      <div className="espp-model-head">
        <h2 className="eyebrow">
          Purchase model{data === null ? '' : ` — ${data.year}`}
          <InfoHint
            text={`What each period buys: your entered base and contribution % chained against the $25k IRS limit, priced at the subscription price of the offering covering its purchase date and ${discountWords} on the lower of it and the FMV.`}
          />
        </h2>
        {data !== null && data.available_years.length > 1 && (
          <Segmented variant="toggle" ariaLabel="Modeled year" value={String(data.year)} onChange={value => onYearSelect(Number(value))}
            options={data.available_years.map(value => ({ value: String(value), label: value }))} />
        )}
      </div>
      <div className="espp-model-grid">
        <div className="card">
          <h3 className="espp-group-heading">Annual assumptions <small>Preview only</small></h3>
          <form
            className="espp-form espp-knobs"
            onSubmit={(e) => {
              e.preventDefault()
              saveAndRecalculate()
            }}
          >
            {/* The two prices are kind="plain" by the app-wide scale rule — they stand against
                5dp columns, where a "$170.79" echo would round the override the chain is run
                at — while the carry-forward is genuinely 2dp money and keeps the default, "="
                arithmetic included. The placeholders name what BLANK resolves to; nothing here
                is ever seeded from the payload (spec §6.2). */}
            <div className="espp-assumption">
              <div>
                <label htmlFor="espp-model-subscription">Subscription price</label>
                <small id="espp-model-subscription-help">All purchases this year</small>
              </div>
              <AmountInput
                id="espp-model-subscription"
                aria-describedby="espp-model-subscription-help"
                kind="plain"
                value={knobs.subscription}
                onValueChange={setKnob('subscription')}
                placeholder="from offerings"
              />
            </div>
            <div className="espp-assumption">
              <div>
                <label htmlFor="espp-model-fmv">Purchase FMV</label>
                <small id="espp-model-fmv-help">Future purchases only</small>
              </div>
              <AmountInput
                id="espp-model-fmv"
                aria-describedby="espp-model-fmv-help"
                kind="plain"
                value={knobs.fmv}
                onValueChange={setKnob('fmv')}
                placeholder="latest quote"
              />
            </div>
            <div className="espp-assumption">
              <div>
                <label htmlFor="espp-model-carry">Carry-forward</label>
                <small id="espp-model-carry-help">From the previous year</small>
              </div>
              <AmountInput
                id="espp-model-carry"
                aria-describedby="espp-model-carry-help"
                value={knobs.carry}
                onValueChange={setKnob('carry')}
                placeholder="last year's carry"
              />
            </div>
            {/* A what-if, not a setting (2026-12-06 spec §5): off by default, never saved, and its note
                says whose rule a reset is. */}
            <label className="espp-reset-toggle">
              <input
                type="checkbox"
                checked={assumeReset}
                onChange={(e) => onAssumeResetChange(e.target.checked)}
              />
              Assume a price reset
            </label>
            <div className="espp-form-actions">
              <BusyButton ref={saveButton} type="submit" className="button button-primary" data-entry-primary=""
                busy={action === 'save' || action === 'preview'} inert={working && action !== 'save' && action !== 'preview'}>
                {dirty ? 'Save period changes & recalculate' : 'Recalculate preview'}
              </BusyButton>
              <SaveStatus state={saveState} />
              <FeedBanner error={saveState.error ? null : error} />
            </div>
          </form>
          {dirty && (
            <p className="espp-warning" role="status">
              {dirtyRows.length === 1
                ? `${dirtyRows[0].label} has unsaved edits. Saving updates just this period.`
                : `Unsaved edits to ${dirtyRows.map(row => row.label).join(', ')}. Saving updates just these periods.`}
            </p>
          )}
          <Disclosure summary="Price sources and reset rules">
            <p className="drill-hint">
              Leave the fields blank and the model prices each purchase from the offering covering its
              purchase date, and takes its FMV from the recorded lot, the purchase-day close or — for
              purchases still ahead — the latest quote. A typed subscription price covers the whole
              year and a typed FMV only the purchases still ahead. Base, additional and contribution % are
              saved per period. Hover or focus a meter bar for each period&apos;s figures.
            </p>
            <p className="drill-hint">
              When a future purchase&apos;s FMV falls below its subscription price, price the later
              purchases of the year from a new offering at that FMV. Whether a reset happens is your
              plan&apos;s rule — the plan documents only link to it.
            </p>
          </Disclosure>
        </div>
        {data !== null && (
          <div className="card espp-estimate">
            <h3 className="espp-group-heading">Purchase estimate · {data.year}</h3>
            {assumptionsDirty && !busy && <p className="espp-warning" role="status">Assumptions changed. Recalculate to update the results.</p>}
            {dirty && <p className="espp-warning">This estimate excludes unsaved period edits.</p>}
            <div className="kpi-row espp-estimates">
              <StatTile
                label="Out of pocket"
                value={formatCurrency(data.totals.out_of_pocket_cost)}
                hint="Your contributions after the carry-forward — what the purchase actually costs you."
              />
              <StatTile
                label="Shares bought"
                // '—' on a pre-batch snapshot (formatShares renders the dash for undefined).
                value={formatShares(data.totals.total_shares)}
                hint="Every share the chain buys this year, both periods together."
              />
              <StatTile
                label="FMV of shares"
                value={formatCurrency(data.totals.fmv_of_shares)}
                hint="The purchased shares valued at the period's fair market value."
              />
              <StatTile
                label="Refunded"
                value={formatCurrency(data.totals.total_refund)}
                hint="Cash the cap sent back — nothing carries when a purchase is capped."
              />
            </div>
            {data.totals.contributions_complete === false && (
              <p className="drill-hint">
                Out of pocket and Refunded count only the periods whose contributions are known.
              </p>
            )}
            <LimitChainMeter data={data} />
            <p className="drill-hint">{sourceLine(data)}</p>
            {/* Advisory, not an error: the chain still ran (net-worth-projection precedent).
                Rendered generically, never matched on text: the price reset line rides in here
                too (2026-12-06 spec §5) — the server composes it, so the card adds none. */}
            {data.warnings.map((warning) => (
              <p key={warning} className="drill-hint espp-warning">
                {warning}
              </p>
            ))}
          </div>
        )}
      </div>
      {/* Outside the data gate: a check is about a stored period, not the chain on screen. */}
      {rateChecks.length > 0 && (
        <ul className="espp-checks espp-warning" aria-label="Rate checks">
          {rateChecks.map(({ period, warning, pct }) => {
            const rate = `${Number(shiftPoint(pct, 2))}%`
            const key = `r${period.id}`
            return (
              <li key={period.id}>
                {`${period.label}: ${warning} `}
                <BusyButton
                  type="button"
                  className="button"
                  aria-label={`Use ${rate} for ${period.label}`}
                  busy={fix.pending === key}
                  inert={working || (fix.pending !== null && fix.pending !== key)}
                  onClick={() =>
                    fix.run({
                      key,
                      request: () => updatePeriodLogged(period.id, { contribution_pct: pct }),
                      reload: () => Promise.resolve(current.current.onRowsSaved()),
                      done: `Set ${period.label} to ${rate}`,
                      undone: `Restored ${period.label}'s rate`,
                    })
                  }
                >
                  {`Use ${rate}`}
                </BusyButton>
              </li>
            )
          })}
        </ul>
      )}
      {data !== null && (
        <div className="card espp-periods">
          <div className="espp-period-tools">
            <h3 className="espp-group-heading">Purchase periods</h3>
            <Segmented ariaLabel="Period layout" size="sm" variant="toggle"
              options={[{ value: 'cards', label: 'Periods' }, { value: 'table', label: 'Full table' }]}
              value={layout} onChange={setLayout} />
          </div>
          {layout === 'cards' && data.periods.length > 1 && <div className="espp-period-tabs">
            <Segmented ariaLabel="Purchase period" variant="toggle" size="sm" value={currentPeriod ?? ''}
              options={data.periods.map(r => ({ value: r.label, label: r.label + (rowIsDirty(r) ? ' •' : '') }))}
              onChange={setPeriod} />
          </div>}
          <div className={`espp-scroll${layout === 'cards' ? ' period-cards' : ''}`} ref={scrollRef}>
            <table className="data-table" aria-label="Purchase periods">
              <thead>
                <tr>
                  <th className="col-identity">Period</th>
                  <th className="num">Subscription</th>
                  <th className="num">FMV</th>
                  <th className="num">Base</th>
                  <th className="num">
                    Additional
                    <InfoHint text="Eligible variable cash in this period — overtime, commissions, performance bonuses. Not a signing bonus or stock income." />
                  </th>
                  <th className="num">Contrib %</th>
                  <th className="num">Contribution</th>
                  <th className="num">Available</th>
                  <th className="num">Price</th>
                  <th className="num">Shares</th>
                  <th className="num">Cost</th>
                  <th className="num">Refund</th>
                  <th className="num">Carry out</th>
                  <th className="num">25k value</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.periods.map((row, index) => (
                  <tr key={rowKey(row)} data-current={currentPeriod === row.label || undefined}
                    data-sources={sources.includes(rowKey(row)) || undefined}
                    data-period-id={row.id ?? undefined} data-period-label={row.label}>
                    <td className="col-identity">
                      {row.label}
                      {provenanceBadge(row) !== null && <span className="badge">{provenanceBadge(row)}</span>}
                      {row.over_limit && <span className="badge">Over limit</span>}
                      {rowIsDirty(row) && <span className="badge">Edited</span>}
                      {(assumptionsDirty || dirtyRows.some(r => data.periods.indexOf(r) <= index)) && <span className="badge">Awaiting recalculation</span>}
                      <span className="drill-hint espp-period-dates">
                        {`${formatDate(row.period_start)} – ${formatDate(row.period_end)}`}
                      </span>
                    </td>
                    <td data-caption="Subscription price" className="num">
                      {/* 5dp column — verbatim. Provenance under it. */}
                      {row.subscription_price}
                      <span className="drill-hint espp-period-dates">
                        {/* A recorded purchase keeps the lot's own subscription price; with no
                            offering covering it there is no offering to name, and it was never the
                            quote (2026-12-06 spec §6). */}
                        {row.subscription_source === 'assumed_reset' && row.offering_start !== null
                          ? `assumed reset · ${formatDate(row.offering_start)}`
                          : row.offering_start !== null
                            ? `${formatDate(row.offering_start)} offering`
                            : row.recorded === true
                              ? 'recorded lot'
                              : data.subscription_source === 'override'
                                ? 'override'
                                : 'latest quote'}
                      </span>
                    </td>
                    <td data-caption="Purchase FMV" className="num">
                      {/* Verbatim, like the subscription beside it (a lot's FMV is 5dp). Per
                          purchase since 2026-12-06 spec §6; a pre-batch row has only the year's
                          FMV, and no provenance to print. */}
                      {row.purchase_fmv ?? data.purchase_fmv}
                      {row.fmv_source !== undefined && (
                        <span className="drill-hint espp-period-dates">{FMV_ROW_WORDS[row.fmv_source]}</span>
                      )}
                    </td>
                    <td data-caption="Base pay" className="num espp-cell" data-period-field="base">
                      <AmountInput
                        value={cellValue(row, 'base')}
                        onValueChange={editCell(rowKey(row), 'base')}
                        aria-label={`${row.label} semi-annual base`}
                      />
                    </td>
                    <td data-caption="Additional pay" className="num espp-cell" data-period-field="additional">
                      <AmountInput
                        value={cellValue(row, 'additional')}
                        onValueChange={editCell(rowKey(row), 'additional')}
                        aria-label={`${row.label} additional payments`}
                      />
                    </td>
                    <td data-caption="Contribution %" className="num espp-cell" data-period-field="pct">
                      {/* Human scale in the box ("14" = 14%, echoed "14%"); the shift to the
                          stored 9dp fraction happens at the wire, in saveAndRecalculate. */}
                      <AmountInput
                        kind="percent"
                        value={cellValue(row, 'pct')}
                        onValueChange={editCell(rowKey(row), 'pct')}
                        aria-label={`${row.label} contribution percent`}
                      />
                    </td>
                    <td data-caption="Contribution" className="num">{formatCurrency(row.contribution)}</td>
                    <td data-caption="Available" className="num">{formatCurrency(row.available)}</td>
                    <td data-caption="Price per share" className="num">{formatCurrency(row.purchase_price)}</td>
                    <td data-caption="Shares" className="num">{formatShares(row.shares)}</td>
                    <td data-caption="Purchase cost" className="num">{formatCurrency(row.cost)}</td>
                    <td data-caption="Refund" className="num">{formatCurrency(row.refund)}</td>
                    <td data-caption="Carry forward" className="num">{formatCurrency(row.carry_forward_out)}</td>
                    <td data-caption="25k value" className="num">{formatCurrency(row.value_25k)}</td>
                    {layout === 'cards' && <td className="period-allocation">
                      <PeriodAllocation row={row} />
                      <button type="button" className="button" aria-expanded={sources.includes(rowKey(row))}
                        onClick={() => setSources(list => list.includes(rowKey(row)) ? list.filter(key => key !== rowKey(row)) : [...list, rowKey(row)])}>
                        {sources.includes(rowKey(row)) ? 'Hide price sources' : 'Show price sources'}
                      </button>
                    </td>}
                    <td className="row-actions">
                      {row.stored && (
                        <BusyButton data-reset
                          type="button"
                          className="button"
                          aria-label={`Reset ${row.label} to derived values`}
                          busy={action === row.id} inert={working && action !== row.id}
                          onClick={() => resetRow(row)}
                        >
                          Reset
                        </BusyButton>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(dirty || assumptionsDirty) && <div className="espp-period-tools">
            <span role="status">{dirty ? `Save changes to ${dirtyRows.map(row => row.label).join(', ')} and recalculate.` : 'Annual preview changed.'}</span>
            <BusyButton type="button" className="button button-primary" busy={saving} inert={busy}
              onClick={saveAndRecalculate}>{dirty ? 'Save period changes' : 'Update estimate'}</BusyButton>
          </div>}
          {data.periods.some((row) => row.contribution_known === false) && (
            <p className="drill-hint">
              — marks a recorded purchase whose contributions were never stored: its shares, price
              and 25k value come from the lot. Type the period&apos;s base and rate, then save, to
              fill in the rest.
            </p>
          )}
          {data.periods.some((row) => row.illustrative === true) && (
            <p className="drill-hint">
              Illustrative rows: nothing is stored or recorded for these purchases yet, so they
              repeat your latest stored period.
            </p>
          )}
        </div>
      )}
    </section>
  )
}

// ── Page ────────────────────────────────────────────────────────────────────────────────

const PAGE_SECTIONS = [{"id":"summary","label":"Summary"},{"id":"lots","label":"Lots"},{"id":"purchase","label":"Purchase model"}] as const

export default function EsppPage() {
  const views = useLocalSections(PAGE_SECTIONS, 'summary', { resolveLegacy: ({ searchParams, hash }) => searchParams.has('lot') || hash.startsWith('#lot') ? { section: 'lots', targetId: searchParams.has('lot') ? `lot-row-${searchParams.get('lot')}` : hash.slice(1) } : searchParams.has('year') || hash.includes('model') ? 'purchase' : null })
  const [lots, setLots] = useState<EsppLotsResponse | null>(
    () => getSnapshot<EsppLotsResponse>('espp:lots') ?? null,
  )
  // The three *Error slots hold an `errorDetail` DETAIL, not a sentence: the page composes
  // one banner from all three below (2026-09-05 motion spec §9).
  const [lotsError, setLotsError] = useState<string | null>(null)
  const [lotsBusy, setLotsBusy] = useState(true)

  const [offerings, setOfferings] = useState<EsppOfferingOut[] | null>(
    () => getSnapshot<EsppOfferingOut[]>('espp:offerings') ?? null,
  )
  const [offeringsError, setOfferingsError] = useState<string | null>(null)
  const [offeringsBusy, setOfferingsBusy] = useState(true)
  // Employer closes for the "use close" chip and the price card — best-effort: a miss just hides
  // the chip. null = the fetch has not answered (the price card holds its skeleton); [] = nothing
  // to draw or no ticker.
  const [bars, setBars] = useState<PricePoint[] | null>(null)

  const [modeler, setModeler] = useState<EsppModelerOut | null>(
    () => getSnapshot<EsppModelerOut>('espp:modeler:default') ?? null,
  )
  const [modelerError, setModelerError] = useState<string | null>(null)
  const [modelerBusy, setModelerBusy] = useState(true)
  // Mirrors the modeler card's derived dirty-rows flag (its onDirtyChange): the page-top
  // $25k tile wears the SAME stale cue the card raises, or the headline would keep
  // asserting a figure the card below disclaims (2026-08-31 review round).
  const [modelerDirty, setModelerDirty] = useState(false)
  // Knobs are NEVER seeded from the echo (spec §6.2): blank means the smart default —
  // subscription from offerings, FMV from the latest quote — and the provenance line
  // says what blank resolved to. They live here so a failed recalculate keeps them.
  const [knobs, setKnobs] = useState<Knobs>({ subscription: '', fmv: '', carry: '' })
  // null = the server's default (the current calendar year).
  const [applied, setApplied] = useState(knobs)
  const assumptionsDirty = applied.subscription !== knobs.subscription || applied.fmv !== knobs.fmv || applied.carry !== knobs.carry
  const [year, setYear] = useState<number | null>(null)
  // The "Assume a price reset" what-if (2026-12-06 spec §5): run-time state like the knobs and the
  // year — off on arrival, never saved.
  const [assumeReset, setAssumeReset] = useState(false)
  // The chart-to-table ring (spec §5.6): the hovered lot's id, or the clicked one held for 2s.
  const [highlightLotId, setHighlightLotId] = useState<number | null>(null)
  const highlightHold = useRef<number | undefined>(undefined)
  const selectLot = (id: number) => {
    views.setSection('lots')
    setHighlightLotId(id)
    // jsdom has no scrollIntoView; the optional call keeps the tests honest about that.
    requestAnimationFrame(() => document.getElementById(`lot-row-${id}`)?.scrollIntoView?.({ block: 'nearest' }))
    window.clearTimeout(highlightHold.current)
    highlightHold.current = window.setTimeout(() => setHighlightLotId(null), 2000)
  }
  // A click within 2s of leaving the page would otherwise setState on an unmounted tree.
  useEffect(() => () => window.clearTimeout(highlightHold.current), [])

  // "Add reset offering" (2026-12-06 spec §5) seeds the offerings form through a keyed remount —
  // PaycheckPage's Apply seed. An explicit click, so replacing a half-typed offering is the
  // asked-for outcome; the form's own Add offering stays the only write.
  const [offeringSeed, setOfferingSeed] = useState<{ form: OfferingFormState; nonce: number } | null>(null)
  const addResetOffering = (suggestion: EsppResetSuggestion) => {
    setOfferingSeed((current) => ({
      form: {
        offering_start: suggestion.offering_start,
        subscription_price: suggestion.subscription_price ?? '',
        notes: `Reset after the ${formatDate(suggestion.after_purchase)} purchase`,
      },
      nonce: (current?.nonce ?? 0) + 1,
    }))
    views.setSection('lots')
  }
  const resetWatch = lots?.reset_watch ?? null

  // Three INDEPENDENT loads: a modeler 422 must not blank the lots table, so each carries
  // its own sequence guard, its own banner and its own busy flag.
  const lotsSeq = useRef(0)
  const offeringsSeq = useRef(0)
  const modelerSeq = useRef(0)
  const barsFetched = useRef(false)

  // Promise callbacks only — no setState in an effect's synchronous body (react-hooks 7).
  const loadLots = () => {
    const seq = ++lotsSeq.current
    return fetchLots()
      .then((data) => {
        if (seq !== lotsSeq.current) return
        // Lazy, once: the chip's bars need the employer ticker, which this payload names.
        // BEFORE the equality skip — the bars are uncached and must arm on any resolution.
        if (!barsFetched.current) {
          if (data.espp_ticker === null) {
            // No ticker, no fetch — and the price card must not wait forever for one.
            setBars((current) => current ?? [])
          } else {
            barsFetched.current = true
            fetchPriceHistory(data.espp_ticker, 3650)
              .then((history) => setBars(history.points))
              .catch(() => setBars([]))
          }
        }
        const previous = getSnapshot<EsppLotsResponse>('espp:lots')
        setSnapshot('espp:lots', data)
        setLotsError(null)
        // Identical payload: nothing re-renders (spec §1).
        if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(data)) return
        setLots(data)
      })
      .catch((err: unknown) => {
        if (seq !== lotsSeq.current) return
        // The previous payload is KEPT: a failed reload here describes the same lots, and
        // dropping them would also destroy a half-typed row in the panel's form.
        setLotsError(errorDetail(err))
      })
      .finally(() => {
        if (seq === lotsSeq.current) setLotsBusy(false)
      })
  }

  const loadOfferings = () => {
    const seq = ++offeringsSeq.current
    return fetchOfferings()
      .then((data) => {
        if (seq !== offeringsSeq.current) return
        const previous = getSnapshot<EsppOfferingOut[]>('espp:offerings')
        setSnapshot('espp:offerings', data)
        setOfferingsError(null)
        if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(data)) return
        setOfferings(data)
      })
      .catch((err: unknown) => {
        if (seq !== offeringsSeq.current) return
        setOfferingsError(errorDetail(err))
      })
      .finally(() => {
        if (seq === offeringsSeq.current) setOfferingsBusy(false)
      })
  }

  // `cacheKey` is passed for the MOUNT's default run only: knob-driven runs are
  // user-parameterized and must not collide with the default in the snapshot cache.
  const loadModeler = (params: ModelerParams = {}, cacheKey?: string) => {
    const seq = ++modelerSeq.current
    return fetchModeler(params)
      .then((data) => {
        if (seq !== modelerSeq.current) return
        if (cacheKey !== undefined) {
          const previous = getSnapshot<EsppModelerOut>(cacheKey)
          setSnapshot(cacheKey, data)
          setModelerError(null)
          if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(data))
            return
        } else {
          setModelerError(null)
        }
        setModeler(data)
      })
      .catch((err: unknown) => {
        if (seq !== modelerSeq.current) return
        // Dropped, unlike the lots: a chain shown under knobs that did not produce it is
        // a lie. The knobs and the year survive in page state.
        setModeler(null)
        setModelerError(errorDetail(err))
      })
      .finally(() => {
        if (seq === modelerSeq.current) setModelerBusy(false)
      })
  }

  // Each stored period's paycheck-rate check (2026-12-06 spec §7) — best-effort, like the bars: a
  // failure hides the checks and nothing else, so it has no banner, busy flag or snapshot.
  const [periods, setPeriods] = useState<EsppPeriodOut[]>([])
  const periodsSeq = useRef(0)
  const loadPeriods = () => {
    const seq = ++periodsSeq.current
    return fetchPeriods()
      .then((data) => {
        if (seq === periodsSeq.current) setPeriods(data)
      })
      .catch(() => {
        if (seq === periodsSeq.current) setPeriods([])
      })
  }

  useEffect(() => {
    loadLots()
    loadOfferings()
    loadModeler({}, 'espp:modeler:default')
    loadPeriods()
  }, [])

  // "We are fetching" flips live in the handlers that cause a fetch, never in the effect.
  const reloadLots = () => {
    setLotsBusy(true)
    setLotsError(null)
    return loadLots()
  }

  // Blank knobs are OMITTED from the query (src/api/espp.ts) — blank means the server's
  // smart default, which is the whole point of the offerings feature. The canonical belt
  // is here, at the read site: a knob typed and saved without a blur must not put
  // "$170.79" in the URL for Decimal() to choke on.
  const runModeler = (yearOverride?: number | null, resetOverride?: boolean) => {
    const target = yearOverride !== undefined ? yearOverride : year
    // The toggle's value travels with ITS run, like the year chip's: setAssumeReset only lands on
    // the next render. Omitted when off, so an unticked run asks exactly what it asked before.
    const reset = resetOverride ?? assumeReset
    setApplied(knobs)
    setModelerBusy(true)
    setModelerError(null)
    return loadModeler({
      subscriptionPrice: canonicalAmount(knobs.subscription.trim(), { expressions: false }),
      purchaseFmv: canonicalAmount(knobs.fmv.trim(), { expressions: false }),
      carryForward: canonicalAmount(knobs.carry.trim()),
      year: target ?? undefined,
      ...(reset ? { assumeReset: true } : {}),
    })
  }

  const toggleAssumeReset = (value: boolean) => {
    setAssumeReset(value)
    runModeler(undefined, value)
  }

  // The chip's year has to travel with THIS run: setYear only lands on the next render.
  const selectYear = (value: number) => {
    setYear(value)
    runModeler(value)
  }

  // A lot write moves the chain too since 2026-12-06 spec §6: a recorded purchase IS a modeler
  // row (its shares, price and 25k value), so the model re-runs with the current knobs and year.
  const onLotsChanged = () => Promise.all([reloadLots(), runModeler()]).then(() => {})

  // The offerings and the chain they price, together: a fresh offerings list re-prices every row.
  // Both re-run with the CURRENT knobs and year.
  const reloadOfferings = () => {
    setOfferingsBusy(true)
    setOfferingsError(null)
    return Promise.all([loadOfferings(), runModeler()]).then(() => {})
  }

  // An offering WRITE also re-checks the lots: a lot's first qualifying day derives from the
  // offering covering it (2026-12-06 spec §2), so its warning can appear or go. The lots reload
  // quietly (no busy flip): the table is not changing shape, only its checks.
  const onOfferingsChanged = () => Promise.all([reloadOfferings(), loadLots()]).then(() => {})

  // ONE banner for three parallel loads (spec §9): only the parts that failed, and only the
  // ones still showing earlier data.
  const loadBanner = describeLoadFailures([
    { noun: 'the lots', detail: lotsError, stale: lots !== null },
    { noun: 'the offerings', detail: offeringsError, stale: offerings !== null },
    { noun: 'the model', detail: modelerError, stale: modeler !== null },
  ])

  // …and ONE Retry for every part that failed: the user asked for the page, not for a feed.
  // An offerings retry re-prices the chain, so it covers the modeler too. A retry changes nothing
  // on the server, so unlike an offering write it re-checks no lots — the first line reloads
  // them when they failed.
  const retryFailedLoads = () => {
    if (lotsError !== null) reloadLots()
    if (offeringsError !== null) reloadOfferings()
    else if (modelerError !== null) runModeler()
  }

  // The Lots tab's "N to review" (2026-12-16 secondary tabs §5): the stored lots and offerings the
  // checks flag — the rows the two "checks" lists show. Only once both lists are in: a partial
  // count would grow under the reader.
  const checks = lots === null || offerings === null ? 0
    : lots.lots.filter((lot) => (lot.warnings ?? []).length > 0).length
      + offerings.filter((offering) => (offering.warnings ?? []).length > 0).length
  const tabBadges = checks > 0 ? {
    lots: { text: `${checks} to review`, tone: 'warn' as const, description: `${checks} ${checks === 1 ? 'check' : 'checks'} to review` },
  } : undefined

  return (
    <div className="page espp-page refined-page">
      <PageFrame title="ESPP" sections={<LocalSectionNav state={views} label="ESPP views" badges={tabBadges} />} resource={{ status: 'ready' }}>
        <FeedBanner error={loadBanner} retry={retryFailedLoads} />
        <PositionStrip
          lots={lots}
          lotsBusy={lotsBusy}
          modeler={modeler}
          modelerBusy={modelerBusy}
          modelerDirty={modelerDirty}
          assumptionsDirty={assumptionsDirty}
        />
        <LocalSectionPanel state={views} section="summary">
          {lots !== null && resetWatch !== null && (
            <ResetWatchBanner ticker={lots.espp_ticker} watch={resetWatch} onAdd={addResetOffering} />
          )}
          {lots !== null && (
            <div className="card-grid">
              <LotAnatomyCard data={lots} onHoverLot={setHighlightLotId} onSelectLot={selectLot} />
              <EsppPriceCard
                ticker={lots.espp_ticker}
                bars={bars}
                offerings={offerings ?? []}
                lots={lots.lots}
              />
            </div>
          )}
        </LocalSectionPanel>
        <LocalSectionPanel state={views} section="lots">
          <Feed
            data={lots}
            busy={lotsBusy}
            staleNoun="the table"
            skeleton={{ height: FEED_SKELETON.esppLots, label: 'Loading lots…' }}
          >
            {(data) => (
              <LotsPanel
                data={data}
                offerings={offerings ?? []}
                highlightId={highlightLotId}
                onChanged={onLotsChanged}
              />
            )}
          </Feed>
          <Feed
            data={offerings}
            busy={offeringsBusy}
            staleNoun="the table"
            skeleton={{ height: FEED_SKELETON.esppOfferings, label: 'Loading offerings…' }}
          >
            {(rows) => (
              <OfferingsPanel
                key={offeringSeed?.nonce ?? 0}
                offerings={rows}
                bars={bars ?? []}
                onChanged={onOfferingsChanged}
                goTo={(section) => views.setSection(section)}
                initialForm={offeringSeed?.form}
              />
            )}
          </Feed>
        </LocalSectionPanel>
        <LocalSectionPanel state={views} section="purchase">
          <div className={`loading-dim${modelerBusy ? ' is-loading' : ''}`}>
            <ModelerCard
              data={modeler}
              knobs={knobs}
              assumptionsDirty={assumptionsDirty}
              // The setter itself: the card hands back an updater, so a keystroke cannot
              // spread a stale sibling over its neighbour.
              onKnobChange={setKnobs}
              onRun={runModeler}
              onYearSelect={selectYear}
              // A period write moves the chain AND its rate check.
              onRowsSaved={() => Promise.all([runModeler(), loadPeriods()]).then(() => {})}
              onDirtyChange={setModelerDirty}
              assumeReset={assumeReset}
              onAssumeResetChange={toggleAssumeReset}
              periods={periods}
              busy={modelerBusy}
            />
          </div>
        </LocalSectionPanel>
      </PageFrame>
    </div>
  )
}
