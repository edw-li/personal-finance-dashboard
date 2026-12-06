import BusyButton from '../components/feedback/BusyButton'
import { SaveButton } from '../components/feedback/SaveButton'
import { SaveStatus } from '../components/feedback/SaveStatus'
import { useEscapeCancel } from '../components/feedback/reveal'
import { useDeleteWithUndo } from '../components/feedback/useDeleteWithUndo'
import { useLatest } from '../components/reorder/useLatest'
import { useRecordFeedback } from '../components/portfolio/useRecordFeedback'
import { LocalSectionNav, LocalSectionPanel, useLocalSections } from '../components/shell/LocalSections'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { describeLoadFailures, errorDetail } from '../api/client'
import {
  createEvent,
  deleteEvent,
  fetchEvents,
  fetchVestingSchedule,
  updateEvent,
} from '../api/comp'
import { getSnapshot, setSnapshot } from '../api/snapshotCache'
import AmountInput from '../components/AmountInput'
import ChartCard from '../components/ChartCard'
import InfoHint from '../components/InfoHint'
import RsuGrantsPanel from '../components/comp/RsuGrantsPanel'
import VestingSchedulePanel, { VestingTiles } from '../components/comp/VestingSchedulePanel'
import {
  TC_CHART_LABEL,
  tcTrajectoryCsv,
  tcTrajectoryOption,
} from '../components/comp/compChartOptions'
import Feed, { FeedBanner } from '../components/shell/Feed'
import Segmented from '../components/shell/Segmented'
import { useScrollEdges } from '../components/useScrollEdges'
import PageFrame from '../components/shell/PageFrame'
import { FEED_SKELETON } from '../components/skeletonMetrics'
import type { CompEventCreate, CompEventOut, VestingScheduleOut } from '../types/api'
import { canonicalAmount } from '../utils/amount'
import { formatCurrency, formatPct, formatShares } from '../utils/format'
import '../components/panels.css'
import './CompPage.css'

// The router's own fence (app/api/comp.py MIN_FOCAL_YEAR/MAX_FOCAL_YEAR) — refuse a typo
// here rather than spending a request on a 422 that says the same thing.
const YEAR_MIN = 1990
const YEAR_MAX = 2100

interface EventFormState {
  focal_year: string
  current_base: string
  new_base: string
  unvested_rsus: string
  unvested_price: string
  refresh_rsus: string
  grant_price: string
  notes: string
}

const EMPTY_EVENT: EventFormState = {
  focal_year: '', current_base: '', new_base: '', unvested_rsus: '',
  unvested_price: '', refresh_rsus: '', grant_price: '', notes: '',
}

/** The four columns that travel in pairs — a subset of both the form and the wire row. */
type EquityField = 'unvested_rsus' | 'unvested_price' | 'refresh_rsus' | 'grant_price'

/**
 * The two products the server multiplies out of this form, and the operands behind them:
 * `unvested_equity = unvested_rsus x unvested_price` and
 * `equity_delta = refresh_rsus x grant_price` (comp_calc.metrics).
 *
 * Both are null the moment EITHER side is missing, which is the whole reason the warning
 * below exists: the server takes a half-filled pair without complaint and simply stops
 * computing the product, so a cleared price silently deletes a quarter of a million
 * dollars of charted equity and says nothing about it.
 */
const EQUITY_PAIRS: {
  fields: [EquityField, EquityField]
  names: [string, string]
  product: string
}[] = [
    {
      fields: ['unvested_rsus', 'unvested_price'],
      names: ['unvested RSUs', 'unvested price'],
      product: 'unvested equity',
    },
    {
      fields: ['refresh_rsus', 'grant_price'],
      names: ['refresh RSUs', 'grant price'],
      product: 'the equity delta',
    },
  ]

/**
 * One sentence per pair THIS EDIT left half-filled, naming the operand orphaned by it.
 *
 * Advisory, never a gate (Task 9 binding): half a pair is a legal row — a grant whose
 * price is not known yet is a real state of the world — so this is said, not enforced. It
 * is derived from the form on every render rather than raised on submit, because the
 * damage is done at the moment the box is cleared and the user is looking at the box.
 *
 * Which is also why it is compared against `stored`, the row as the server has it: a row
 * that arrived half-paired already reads that way in the table, and greeting every open of
 * it with a warning about a state the user did not just create is how a sentence stops
 * being read (review M9). `stored` is undefined for a new row, so the first half-filled
 * pair typed into one does differ — from nothing at all — and is named.
 */
function orphanWarnings(form: EventFormState, stored: CompEventOut | undefined): string[] {
  const warnings: string[] = []
  for (const { fields, names, product } of EQUITY_PAIRS) {
    const filled = fields.map((field) => form[field].trim() !== '')
    if (filled[0] === filled[1]) continue // whole, or gone entirely — nothing orphaned
    const was = fields.map((field) => (stored?.[field] ?? '') !== '')
    if (was[0] === filled[0] && was[1] === filled[1]) continue // not this edit's doing
    const kept = filled[0] ? 0 : 1
    const gone = 1 - kept
    const subject = `${names[kept].charAt(0).toUpperCase()}${names[kept].slice(1)}`
    warnings.push(
      `${subject} is set but ${names[gone]} is blank — ${product} will be cleared, not computed.`,
    )
  }
  return warnings
}

// ── Columns ─────────────────────────────────────────────────────────────────────────────

type ColumnSet = 'entered' | 'computed' | 'all'

const COLUMN_SETS = [
  { value: 'entered', label: 'Entered' },
  { value: 'computed', label: 'Computed' },
  { value: 'all', label: 'All' },
] as const

/**
 * One column of the focal-history table (2026-09-13 polish spec §7; audit X1: sixteen columns
 * parked Edit/Delete 461px past the scroller's edge at 1440). `kind` is what the column-set
 * toggle filters on: what a reader TYPED (the form's boxes and the note) against what the server
 * computed at read time (the deltas, unvested equity and total comp). Year and the action cell
 * are not in this list — they frame every set, sticky at either edge.
 */
interface EventColumn {
  key: string
  label: string
  kind: 'entered' | 'computed'
  numeric: boolean
  render: (event: CompEventOut) => ReactNode
  title?: (event: CompEventOut) => string | undefined
}

const EVENT_COLUMNS: readonly EventColumn[] = [
  { key: 'current_base', label: 'Current base', kind: 'entered', numeric: true, render: (e) => formatCurrency(e.current_base) },
  { key: 'new_base', label: 'New base', kind: 'entered', numeric: true, render: (e) => formatCurrency(e.new_base) },
  { key: 'base_delta', label: 'Base delta', kind: 'computed', numeric: true, render: (e) => formatCurrency(e.base_delta) },
  { key: 'base_delta_pct', label: 'Base delta %', kind: 'computed', numeric: true, render: (e) => formatPct(e.base_delta_pct) },
  { key: 'unvested_rsus', label: 'Unvested RSUs', kind: 'entered', numeric: true, render: (e) => formatShares(e.unvested_rsus) },
  { key: 'unvested_price', label: 'Unvested price', kind: 'entered', numeric: true, render: (e) => formatCurrency(e.unvested_price) },
  { key: 'unvested_equity', label: 'Unvested equity', kind: 'computed', numeric: true, render: (e) => formatCurrency(e.unvested_equity) },
  { key: 'refresh_rsus', label: 'Refresh RSUs', kind: 'entered', numeric: true, render: (e) => formatShares(e.refresh_rsus) },
  { key: 'grant_price', label: 'Grant price', kind: 'entered', numeric: true, render: (e) => formatCurrency(e.grant_price) },
  { key: 'equity_delta', label: 'Equity delta', kind: 'computed', numeric: true, render: (e) => formatCurrency(e.equity_delta) },
  { key: 'equity_delta_pct', label: 'Equity delta %', kind: 'computed', numeric: true, render: (e) => formatPct(e.equity_delta_pct) },
  { key: 'tc_before', label: 'TC before', kind: 'computed', numeric: true, render: (e) => formatCurrency(e.tc_before) },
  { key: 'tc_after', label: 'TC after', kind: 'computed', numeric: true, render: (e) => formatCurrency(e.tc_after) },
  // The cell ellipsises a long note (CompPage.css), so the full text is the hover title —
  // `undefined`, never null, or React would render a literal title="null" on every unnoted row.
  { key: 'notes', label: 'Notes', kind: 'entered', numeric: false, render: (e) => e.notes ?? '—', title: (e) => e.notes ?? undefined },
]

// ── Events ──────────────────────────────────────────────────────────────────────────────

/**
 * The focal-history table and the one form that doubles as add-row and row editor
 * (TransactionsPanel / EsppPage idiom). It owns its form state, and the page hands it a
 * replaced `events` array rather than remounting it — so a failed reload cannot destroy a
 * half-typed row.
 */
function EventsPanel({
  events,
  onChanged,
}: {
  events: CompEventOut[]
  onChanged: () => void | Promise<void>
}) {
  const [form, setForm] = useState<EventFormState>(EMPTY_EVENT)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Single-flight across the panel (SecuritiesPanel's busy flag).
  const [busy, setBusy] = useState(false)
  const { formRef: editorRef, state: saveState, ...feedback } = useRecordFeedback(form, events, 'data-comp-event-id')
  const current = useLatest({ onChanged, editingId })
  const deleteWithUndo = useDeleteWithUndo()
  const cancelEdit = () => {
    if (busy) return
    feedback.focusRow(editingId)
    setEditingId(null)
    setForm(EMPTY_EVENT)
    feedback.begin(EMPTY_EVENT)
    setError(null)
  }
  useEscapeCancel(editorRef, cancelEdit, editingId !== null && !busy)
  // Which half of the table is showing (2026-09-13 polish spec §7). Entered by default: the
  // typed columns plus Notes fit a 1440 viewport with no horizontal scroll, so the actions stay
  // in view. A view choice, not a preference — not persisted.
  const [columnSet, setColumnSet] = useState<ColumnSet>('entered')
  const visibleColumns = EVENT_COLUMNS.filter(
    (column) => columnSet === 'all' || column.kind === columnSet,
  )
  // The scroller's edge cue (data-scroll-more) — the shared hook; null while no table renders.
  const scrollRef = useRef<HTMLDivElement>(null)
  useScrollEdges(scrollRef)

  const set = (field: keyof EventFormState) => (value: string) =>
    setForm((f) => ({ ...f, [field]: value }))

  const startEdit = (event: CompEventOut) => {
    setEditingId(event.id)
    // The server's own quantized strings, verbatim: nothing is reformatted on the way into
    // a box whose contents are about to be sent back.
    const next: EventFormState = {
      focal_year: String(event.focal_year),
      current_base: event.current_base,
      new_base: event.new_base ?? '',
      unvested_rsus: event.unvested_rsus ?? '',
      unvested_price: event.unvested_price ?? '',
      refresh_rsus: event.refresh_rsus ?? '',
      grant_price: event.grant_price ?? '',
      notes: event.notes ?? '',
    }
    setForm(next)
    feedback.begin(next)
    setError(null)
    feedback.reveal('#comp-focal-year')
  }

  const submit = () => {
    if (busy) return
    const yearText = form.focal_year.trim()
    const base = form.current_base.trim()
    if (!yearText || !base) {
      // An empty string reaches the API as `""` and 422s as an opaque decimal-parse error
      // (TransactionsPanel's Task 14 review M2 lesson).
      setError('Focal year and current base are required')
      feedback.reveal(!form.focal_year.trim() ? '#comp-focal-year' : '#comp-current-base')
      return
    }
    const year = Number(yearText)
    if (!Number.isInteger(year) || year < YEAR_MIN || year > YEAR_MAX) {
      // The server's own sentence: it is already in this box's vocabulary (a year is a
      // year on both sides), so quoting it keeps one wording for one rule.
      setError(`focal_year must be between ${YEAR_MIN} and ${YEAR_MAX}`)
      feedback.reveal('#comp-focal-year')
      return
    }
    setBusy(true)
    setError(null)
    // The FULL row on both verbs (Task 4 review M6's binding): the router validates the
    // MERGED event, so a delta PATCH would 422 on a stored field this form never touched.
    // Every nullable column travels as an explicit null when its box is blank — on PATCH
    // that is comp's ratified CLEAR (the one router where null is not a no-op), and on
    // POST it is simply the column's own default said out loud.
    //
    // TWO belts, split by the COLUMN'S SCALE (the app-wide kind rule): `new_base` is a
    // Numeric(12,2) like the base beside it, so its box is kind="money" and its belt
    // evaluates "=" exactly as the box does. The four equity columns keep MORE than two
    // decimals — Numeric(12,4) counts and Numeric(14,4) prices — and the evaluator
    // quantizes to 2dp, so an evaluated "=1/8" would commit 0.13 where 0.125 was meant.
    // Those boxes are kind="shares"/"plain", neither of which evaluates, and their belt
    // must agree: { expressions: false } leaves the text verbatim for the server's 422 to
    // answer. The '' -> null rule is identical on both.
    //
    // Each takes only the fields it is FOR, rather than `keyof EventFormState`: handing a
    // fine-grained column to the money belt is the exact silent bug this pair exists to
    // prevent, so it is a compile error rather than a comment. `EquityField` is already
    // precisely the set of >2dp columns on this form.
    const blankMoney = (field: 'new_base') => {
      const text = form[field].trim()
      return text === '' ? null : canonicalAmount(text)
    }
    const blankFine = (field: EquityField) => {
      const text = form[field].trim()
      return text === '' ? null : canonicalAmount(text, { expressions: false })
    }
    const body: CompEventCreate = {
      focal_year: year,
      current_base: canonicalAmount(base),
      new_base: blankMoney('new_base'),
      unvested_rsus: blankFine('unvested_rsus'),
      unvested_price: blankFine('unvested_price'),
      refresh_rsus: blankFine('refresh_rsus'),
      grant_price: blankFine('grant_price'),
      // Free text, and the one nullable column that is NOT a number: it keeps the plain
      // '' -> null rule and never touches an amount belt.
      notes: form.notes.trim() || null,
    }
    const request = editingId !== null ? updateEvent(editingId, body) : createEvent(body)
    void saveState.run(() => request.then((saved) => {
      // Focus before resetting: an AmountInput blur must commit into the old form.
      if (editingId !== null) feedback.focusRow(editingId)
      else document.getElementById('comp-focal-year')?.focus()
      setForm(EMPTY_EVENT)
      feedback.saved(EMPTY_EVENT, saved?.id ?? editingId, true)
      setEditingId(null)
      return current.current.onChanged()
    })).finally(() => setBusy(false))
  }

  const remove = (event: CompEventOut) => {
    if (busy) return
    setBusy(true)
    void deleteWithUndo({
      name: `the ${event.focal_year} comp event`,
      row: feedback.row(event.id),
      request: () => deleteEvent(event.id),
      onDeleted: () => {
        if (current.current.editingId === event.id) {
          setEditingId(null)
          setForm(EMPTY_EVENT)
          feedback.begin(EMPTY_EVENT)
        }
        return current.current.onChanged()
      },
      onRestored: () => current.current.onChanged(),
      restoredRow: () => feedback.row(event.id),
      focusAfter: feedback.focusAfterDelete(event.id),
    }).finally(() => setBusy(false))
  }

  // The row being edited, as the SERVER has it — looked up in the current feed, so a
  // reload that replaces the array keeps answering for the same id.
  const orphans = orphanWarnings(form, events.find((e) => e.id === editingId))

  return (
    <section className="card">
      <h2 className="eyebrow">
        Focal history
        <InfoHint text="One row per focal year: base moves, grants, and the computed equity and TC deltas. Entered shows the typed columns, Computed the server's deltas, unvested equity and total comp, All both." />
      </h2>
      <p className="drill-hint">
        One row per focal year. The base is the salary the year started on and the new base
        is what it moved to — leave it blank for a year without a raise. RSU counts and
        their prices travel in pairs: the unvested pair values the equity already granted,
        the refresh pair values the new grant. The Computed columns — base and equity deltas,
        unvested equity, total comp — are the server&apos;s, computed at read time.
      </p>
      {/* A save that failed, not a feed that is behind: the bare alert, with no stale cue
          and nothing to retry — the form itself is the retry. */}
      {orphans.length > 0 && (
        // Not an error banner: nothing failed and nothing is blocked. React text nodes, so
        // the sentences are escaped by construction — though every one of them is this
        // file's own constant.
        <div className="comp-warnings">
          {orphans.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      )}
      <form
        ref={editorRef}
        onChangeCapture={() => { setError(null); saveState.clearError() }}
        className="comp-form"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <label>
          Focal year
          <input
            // The form's first entry field, so the save-success path can hand the caret
            // back to it by id (spec §5.1's focus-return).
            id="comp-focal-year"
            className="field-input"
            inputMode="numeric"
            value={form.focal_year}
            onChange={(e) => set('focal_year')(e.target.value)}
          />
        </label>
        {/* The six figure boxes are AmountInputs: select-all on focus, canonical on blur,
            a formatted echo while blurred. No data-entry-scope on this form — it is one
            row, so Enter stays the browser's own implicit submit.
            KIND BY COLUMN SCALE (the app-wide rule): only the two Numeric(12,2) bases are
            kind="money". The counts are Numeric(12,4) and the two prices Numeric(14,4), so
            a "$183.25" echo over a stored 183.2508 would be a lie and the 2dp "="
            evaluator would coarsen the column — those wear shares/plain, which show the
            text verbatim and refuse "=" outright (submit's belts agree). */}
        <label>
          Current base
          <AmountInput id="comp-current-base" value={form.current_base} onValueChange={set('current_base')} />
        </label>
        <label>
          New base
          <AmountInput value={form.new_base} onValueChange={set('new_base')} />
        </label>
        <label>
          Unvested RSUs
          <AmountInput
            kind="shares"
            value={form.unvested_rsus}
            onValueChange={set('unvested_rsus')}
          />
        </label>
        <label>
          Unvested price
          <AmountInput
            kind="plain"
            value={form.unvested_price}
            onValueChange={set('unvested_price')}
          />
        </label>
        <label>
          Refresh RSUs
          <AmountInput
            kind="shares"
            value={form.refresh_rsus}
            onValueChange={set('refresh_rsus')}
          />
        </label>
        <label>
          Grant price
          <AmountInput
            kind="plain"
            value={form.grant_price}
            onValueChange={set('grant_price')}
          />
        </label>
        <label className="span-2">
          Notes
          <input
            className="field-input"
            value={form.notes}
            onChange={(e) => set('notes')(e.target.value)}
          />
        </label>
        <div className="comp-form-actions">
          <SaveButton type="submit" className="button button-primary" state={saveState} inert={busy && saveState.status !== 'saving'}>
            {editingId !== null ? 'Save event' : 'Add event'}
          </SaveButton>
          <SaveStatus state={saveState} />
          <FeedBanner error={error} />
          {editingId !== null && (
            <BusyButton
              type="button"
              className="button"
              aria-label="Cancel the comp event edit"
               onClick={cancelEdit}
              inert={busy}
            >
              Cancel
            </BusyButton>
          )}
        </div>
      </form>
      {events.length > 0 && (
        <div className="comp-column-set">
          <span className="eyebrow">Columns</span>
          <Segmented
            variant="toggle"
            size="sm"
            ariaLabel="Focal history columns"
            options={COLUMN_SETS}
            value={columnSet}
            onChange={setColumnSet}
          />
        </div>
      )}
      {/* The scroller renders before its first row: useScrollEdges reads the ref ONCE, at
          mount, so a wrapper that only appears with the first row would never arm (lead note,
          2026-09-13). Empty, it is a zero-height `overflow-x: auto` box. */}
      <div className="comp-scroll" ref={scrollRef}>
        {events.length > 0 && (
          <table className="data-table">
            <thead>
              <tr>
                {/* Year and the action cell frame every set: sticky left and right (panels.css,
                    2026-09-13 polish spec §7). */}
                <th className="col-identity">Year</th>
                {visibleColumns.map((column) => (
                  <th key={column.key} className={column.numeric ? 'num' : undefined}>
                    {column.label}
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {events.map((event) => (
                <tr key={event.id} data-comp-event-id={event.id} aria-current={editingId === event.id ? true : undefined} className={event.id === editingId ? 'is-editing' : undefined}>
                  <td className="col-identity">{event.focal_year}</td>
                  {/* Every figure is the server's, rendered as it arrived — the computed half is
                      comp_calc's and none of it is re-derived here (global rule 9). */}
                  {visibleColumns.map((column) => (
                    <td
                      key={column.key}
                      className={
                        column.numeric ? 'num' : column.key === 'notes' ? 'comp-notes-cell' : undefined
                      }
                      title={column.title?.(event)}
                    >
                      {column.render(event)}
                    </td>
                  ))}
                  <td className="row-actions">
                    <BusyButton
                      type="button"
                      className="button"
                      aria-label={`Edit the ${event.focal_year} comp event`}
                      data-edit inert={busy} onClick={() => startEdit(event)}
                    >
                      Edit
                    </BusyButton>
                    <BusyButton
                      type="button"
                      className="button"
                      aria-label={`Delete the ${event.focal_year} comp event`}
                      disabled={busy}
                      data-delete onClick={() => remove(event)}
                    >
                      Delete
                    </BusyButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  )
}

// ── Page ────────────────────────────────────────────────────────────────────────────────

const PAGE_SECTIONS = [{"id":"summary","label":"Summary"},{"id":"vesting","label":"Vesting"},{"id":"manage","label":"Manage"}] as const

export default function CompPage() {
  const views = useLocalSections(PAGE_SECTIONS, 'summary', { resolveLegacy: ({ searchParams, hash }) => searchParams.has('grant') || hash.includes('vesting') ? 'vesting' : hash.includes('focal') || hash.includes('grant') ? 'manage' : null })
  const cachedEvents = getSnapshot<CompEventOut[]>('comp:events')
  const [events, setEvents] = useState<CompEventOut[] | null>(cachedEvents ?? null)
  // Both *Error slots hold an `errorDetail` DETAIL, not a sentence: the page composes one
  // banner from them below (2026-09-05 motion spec §9). Named for its feed, too — with two
  // of them a bare `error` no longer says which.
  const [eventsError, setEventsError] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  // false once a revalidation actually CHANGES the data — the chart may animate again.
  const [fromCache, setFromCache] = useState(cachedEvents !== undefined)
  // Two writes in a row are two feeds in flight; only the newest may land or complain
  // (the seqRef recipe — NetWorthPage/PortfolioPage).
  const seqRef = useRef(0)

  // The SECOND, independent feed (EsppPage's multi-section pattern): grants and their computed
  // schedule are a different entity from the focal history, so a 503 on one must not blank the
  // other. Its own sequence guard, its own banner, its own busy flag.
  const [schedule, setSchedule] = useState<VestingScheduleOut | null>(
    () => getSnapshot<VestingScheduleOut>('comp:schedule') ?? null,
  )
  const [scheduleError, setScheduleError] = useState<string | null>(null)
  const [scheduleBusy, setScheduleBusy] = useState(true)
  const scheduleSeq = useRef(0)

  // Promise callbacks only — no setState in an effect's synchronous body (react-hooks 7).
  // The mount fetch is covered by the initial busy value; the handlers below flip it.
  const load = () => {
    const seq = ++seqRef.current
    return fetchEvents()
      .then((data) => {
        if (seq !== seqRef.current) return
        const previous = getSnapshot<CompEventOut[]>('comp:events')
        setSnapshot('comp:events', data)
        setEventsError(null)
        // Identical payload: nothing re-renders, the chart stays still (spec §1).
        if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(data)) return
        setFromCache(false)
        setEvents(data)
      })
      .catch((err: unknown) => {
        if (seq !== seqRef.current) return
        // The previous payload is KEPT: a failed reload here describes the same events,
        // and dropping them would also destroy a half-typed row in the panel's form
        // (EsppPage's same-entity rule). The banner appends the stale cue only when a
        // table is actually still on screen.
        setEventsError(errorDetail(err))
      })
      .finally(() => {
        if (seq === seqRef.current) setBusy(false)
      })
  }

  const loadSchedule = () => {
    const seq = ++scheduleSeq.current
    return fetchVestingSchedule()
      .then((data) => {
        if (seq !== scheduleSeq.current) return
        const previous = getSnapshot<VestingScheduleOut>('comp:schedule')
        setSnapshot('comp:schedule', data)
        setScheduleError(null)
        if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(data)) return
        setSchedule(data)
      })
      .catch((err: unknown) => {
        if (seq !== scheduleSeq.current) return
        // The previous payload is KEPT, like the events feed: a failed reload describes the
        // same grants, and dropping them would destroy a half-typed row in the grants form.
        setScheduleError(errorDetail(err))
      })
      .finally(() => {
        if (seq === scheduleSeq.current) setScheduleBusy(false)
      })
  }

  useEffect(() => {
    load()
    loadSchedule()
  }, [])

  // "We are fetching" flips live in the handlers that cause a fetch, never in the effect.
  const reload = () => {
    setBusy(true)
    setEventsError(null)
    return load()
  }

  const reloadSchedule = () => {
    setScheduleBusy(true)
    setScheduleError(null)
    return loadSchedule()
  }

  // A comp event moves the schedule card WITHOUT moving any grant: the seed chips are built
  // from focal years with refresh RSUs and no grant yet, and the drift warnings compare the
  // two tables. So an event write reloads both feeds; a grant write (below) reloads only its
  // own — grants never touch the focal history.
  const onEventsChanged = () => {
    return Promise.all([reload(), reloadSchedule()]).then(() => {})
  }

  // The legend picks the page mirrors back into the option (§9).
  const [tcLegend, setTcLegend] = useState<Record<string, boolean>>({})
  // Memoized: EChart keys its effect on [option] with notMerge, so a fresh object every
  // render would replay the chart on unrelated state flips (AllocationPanel's note).
  const trajectory = useMemo(
    () => (events === null ? null : tcTrajectoryOption(events, { selected: tcLegend })),
    [events, tcLegend],
  )

  // The schedule leads: its tiles are the page's most prominent stale surface (2026-08-31 review).
  const loadBanner = describeLoadFailures([
    { noun: 'the vesting schedule', detail: scheduleError, stale: schedule !== null },
    { noun: 'the comp events', detail: eventsError, stale: events !== null },
  ])
  const retryFailedLoads = () => {
    if (scheduleError !== null) reloadSchedule()
    if (eventsError !== null) reload()
  }

  return (
    <div className="page comp-page">
      {/* Nothing is loaded page-wide: the two feeds below own their own lifecycles, so the
          frame is only the title row. */}
      <PageFrame title="Comp" sections={<LocalSectionNav state={views} label="Comp views" />} resource={{ status: 'ready', fromCache }}>
        <FeedBanner error={loadBanner} retry={retryFailedLoads} />
        {/* The headline strip belongs to the views that read the schedule (2026-09-13 polish
            spec §12): on Manage the tiles have no bearing on the two forms, so the strip is not
            drawn there. The tab strip above is sticky, so nothing else moves when it goes. */}
        {views.section !== 'manage' && (
          <Feed
            data={schedule}
            busy={scheduleBusy}
            staleNoun="the schedule"
            // Its own sentence, not the schedule card's: two identical hidden labels would
            // read out one after the other while the one feed behind them loads.
            skeleton={{ height: FEED_SKELETON.compVesting, label: 'Loading vesting totals…' }}
          >
            {(s) => <VestingTiles schedule={s} />}
          </Feed>
        )}
        <LocalSectionPanel state={views} section="summary">

          <ChartCard
            title={TC_CHART_LABEL}
            hint="Base salary stacked under the unvested equity value each review statement gives — this app's total-comp proxy; the line is the server's own total."
            ariaLabel="Stacked bar chart of base salary and the stated unvested equity value per comp review, with total comp as a line"
            option={trajectory}
            empty="No comp reviews yet — record one in Manage."
            exportName="total-comp"
            csv={events === null ? undefined : () => tcTrajectoryCsv(events)}
            height={320}
            // Dimmed by the SAME flag as the table above it: both are drawn from one payload,
            // and a chart left bright while the table beside it says "may be showing earlier
            // data" would be the one thing the eye is on claiming to be current.
            busy={busy || events === null}
            onLegendChange={(selected) => setTcLegend((current) => ({ ...current, ...selected }))}
            footer={
              events !== null && events.length === 0 ? (
                // The empty sentence names Manage; this is the door (2026-09-13 polish spec §14).
                <button type="button" className="button" onClick={() => views.setSection('manage')}>
                  Record a comp review in Manage
                </button>
              ) : (
                <p className="drill-hint">
                  Total comp as this app defines it: the base each review landed on, stacked under
                  the unvested equity value its statement gives, which already includes that
                  review&apos;s new grants (the sheet has no TC column — this is the proxy, and the
                  line is the server&apos;s own total).
                </p>
              )
            }
          />
        </LocalSectionPanel>
        <LocalSectionPanel state={views} section="vesting">
          <Feed
            data={schedule}
            busy={scheduleBusy}
            staleNoun="the schedule"
            skeleton={{ height: 280, label: 'Loading the vesting schedule…' }}
          >
            {(s) => (
              <>

                <VestingSchedulePanel schedule={s} goTo={(section) => views.setSection(section)} />
              </>
            )}
          </Feed>
        </LocalSectionPanel>
        <LocalSectionPanel state={views} section="manage">
          <Feed
            data={events}
            busy={busy}
            staleNoun="the table"
            skeleton={{ height: FEED_SKELETON.compEvents, label: 'Loading comp events…' }}
          >
            {(rows) => <EventsPanel events={rows} onChanged={onEventsChanged} />}
          </Feed>
          <Feed
            data={schedule}
            busy={scheduleBusy}
            staleNoun="the schedule"
            skeleton={{ height: 280, label: 'Loading the vesting schedule…' }}
          >
            {(s) => (
              <>
                <RsuGrantsPanel
                  grants={s.grants}
                  seedCandidates={s.seed_candidates}
                  onChanged={reloadSchedule}
                />

              </>
            )}
          </Feed>
        </LocalSectionPanel>
      </PageFrame>
    </div>
  )
}
