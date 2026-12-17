import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import type { Ref, RefObject } from 'react'
import { flushSync } from 'react-dom'
import Dialog from '../dialog/Dialog'
import BusyButton from '../feedback/BusyButton'
import InfoHint from '../InfoHint'
import { blurActiveInside, revealEditor } from '../feedback/reveal'
import { ALLOCATION_DIMENSIONS, allocationLabel, ASSET_CLASSES, displayLabel, GEOGRAPHIES, saveAllocationTargets } from '../../api/allocation'
import type { AllocationData, AllocationTarget } from '../../api/allocation'
import type { OwnerScope } from '../../api/netWorth'
import { errorDetail } from '../../api/client'
import { undoBatch } from '../../api/lifecycle'
import { formatCurrency, formatDate, formatPct, formatPoints } from '../../utils/format'
import { useToast } from '../ToastProvider'
import ClassifyButton from './ClassifyButton'
import { useAfterDialog } from './useAfterDialog'

type Saving = 'draft' | 'active' | null

function percentageUnits(raw: string): number | null {
  if (!/^\d{1,3}(\.\d{1,4})?$/.test(raw.trim())) return null
  const [whole, decimal = ''] = raw.trim().split('.')
  const units = Number(whole) * 10_000 + Number(decimal.padEnd(4, '0'))
  return units <= 1_000_000 ? units : null
}

/** The same targets, row for row, as typed: a close of the editor would lose nothing between them. */
function sameTargets(a: AllocationTarget[], b: AllocationTarget[]): boolean {
  return a.length === b.length && a.every((row, index) => row.key === b[index].key
    && row.target_pct === b[index].target_pct && row.tolerance_pp === b[index].tolerance_pp)
}

export interface AllocationTargetHandle {
  open: (from: HTMLButtonElement) => void
}

export default function AllocationTargetEditor({ data, owner, onChanged, onClassify, unclassifiedCount = 0, ref }: {
  ref?: Ref<AllocationTargetHandle>
  data: AllocationData; owner: OwnerScope; onChanged: () => void
  /** The Security classifications card's focusUnclassified(), when the page has one. */
  onClassify?: () => void
  /** Members of the Unclassified slice — the N in "Classify these N holdings". */
  unclassifiedCount?: number
}) {
  const [editing, setEditing] = useState(false)
  // The editor opens in a dialog (2026-12-09 dialog surfaces spec #14), kept mounted so that Classify —
  // which puts the dialog layer away (AllocationPanel's classify) — keeps what was typed (I10). The form
  // mounts on the first Set/Edit targets; `formGeneration` numbers the fresh forms (0: none yet) and is part
  // of the form's key. A press after Close editor, ×, Escape or a save starts a fresh form, seeded from the
  // data as main's unmount-and-mount did; a press after Classify finds the typed targets waiting. The
  // generation moves as the dialog OPENS, never as it closes, so the closing dialog still shows the form the
  // reader closed.
  const [formGeneration, setFormGeneration] = useState(0)
  const freshNext = useRef(true)
  // Raised while the page's onClassify runs: its close of the dialog layer reaches onClose, which then
  // keeps the typed targets and leaves the caret to Classify.
  const classifying = useRef(false)
  // The form's own save, held here so the dialog can hold ×, Escape and Close editor while it is on the wire.
  const [saving, setSaving] = useState<Saving>(null)
  /** Closing the editor now would lose typed targets (2026-12-09 dialog polish spec §4.2, §5): the form's rows
   *  differ from the ones it opened on, and no save is on the wire. The form reports it up to here, where its
   *  dialog is, and its foot's "Unsaved changes" reads it back: the dialog's `unsaved` is this same word. */
  const [unsaved, setUnsaved] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  // The form's root element (a <div>, not a <form>): what its blur and its opening reveal look inside.
  const formRoot = useRef<HTMLDivElement>(null)
  const afterDialog = useAfterDialog()
  const focusTrigger = () => trigger.current?.focus()
  // Ending the edit: the next press starts a fresh form, and the caret goes back to the trigger once the
  // dialog has let go of the page (the dialog's handlers run while the page under it is inert) — the
  // field that held it blurred first, as the trigger's focus used to blur it (D16).
  const landOnTrigger = () => {
    blurActiveInside(formRoot)
    freshNext.current = true
    afterDialog(focusTrigger)
  }
  const cancel = () => { landOnTrigger(); setEditing(false) }
  const openEditor = (from: HTMLButtonElement) => {
    trigger.current = from
    flushSync(() => {
      if (freshNext.current) {
        freshNext.current = false
        setFormGeneration((generation) => generation + 1)
      }
      setEditing(true)
    })
    // Reveal the first target's cell even when the complete target table is taller than the dialog.
    revealEditor(formRoot.current?.querySelector('tbody input')?.closest('td') ?? formRoot.current)
  }
  useImperativeHandle(ref, () => ({ open: openEditor }))
  const classify = onClassify && (() => {
    classifying.current = true
    try {
      onClassify()
    } finally {
      classifying.current = false
    }
  })
  const saved = data.draft_target_set ?? data.target_set
  const dimension = ALLOCATION_DIMENSIONS.find((option) => option.value === data.by)?.label ?? data.by
  const explainer = `Targets are your planning choices. Drift uses ${formatCurrency(data.total_market_value)} in priced holdings${
    data.as_of ? ` · quotes from ${formatDate(data.as_of)}` : ''}. Positive drift means above target.`
  const action = <button className="button" aria-haspopup="dialog" onClick={event => openEditor(event.currentTarget)}>
    {saved ? 'Edit targets' : 'Set targets'}
  </button>
  // No active targets (2026-12-16 secondary tabs spec §4): the card rests as ONE row — the title, the
  // empty-state sentence, the action — and the drift explanation, which has no drift to explain yet,
  // rides an info hint on the title. With targets set the card is as it was.
  const empty = data.target_set === null
  return <section className={`card allocation-targets${empty ? ' allocation-upkeep' : ''}`} aria-label="Allocation targets">
    {empty
      ? <div className="card-title-row">
          <div className="allocation-upkeep-lead">
            <h2 className="eyebrow">Your allocation targets<InfoHint text={explainer} /></h2>
            <p className="empty-note allocation-upkeep-state">No active targets for this dimension and owner. Set your own weights when you are ready.</p>
          </div>
          {action}
        </div>
      : <>
          <div className="card-title-row">
            <h2 className="eyebrow">Your allocation targets</h2>
            {action}
          </div>
          <p className="hint">{explainer}</p>
        </>}
    {data.draft_target_set && <p className="hint">An unfinished draft is saved. Current drift still uses your active targets.</p>}
    {/* The trigger that opened the editor receives focus on return, including the chart shortcut. A save's close says
        it saved (2026-12-09 dialog polish spec §6.1) — never a close while the save is still on the wire: Classify
        puts the dialog layer away whatever it holds, and an earlier save's Undo closes it too. */}
    <Dialog id="portfolio:allocation-targets" open={editing} title={`Allocation targets — ${dimension}`} size="m" keepMounted
      unsaved={unsaved} busy={saving !== null} beat={saving === null} returnTo={trigger}
      onClose={() => { if (classifying.current) setEditing(false); else cancel() }}>
      {formGeneration > 0 && <TargetForm key={`${data.by}:${data.scope_key}:${saved?.updated_at ?? ''}:${formGeneration}`} formRoot={formRoot}
        data={data} owner={owner} saving={saving} setSaving={setSaving}
        onSaved={() => { landOnTrigger(); onChanged(); setEditing(false) }} onCancel={cancel} onUndoFailed={focusTrigger}
        onClassify={classify} unclassifiedCount={unclassifiedCount} unsaved={unsaved} onUnsavedChange={setUnsaved} />}
    </Dialog>
    {data.target_set && <div className="holdings-scroll"><table className="port-table">
      <thead><tr><th scope="col">Category</th><th scope="col" className="num">Current</th><th scope="col" className="num">Target</th>
        <th scope="col" className="num">Tolerance (pp)</th><th scope="col" className="num">Drift (pp)</th><th scope="col" className="num">Dollar drift</th><th scope="col">Status</th></tr></thead>
      <tbody>{data.drift.map((row) => <tr key={row.key}>
        <th scope="row">{displayLabel(row.key, row.label, data.by)}</th><td className="num">{formatPct(row.weight_pct, { signed: false })}</td>
        <td className="num">{Number(row.target_pct).toLocaleString()}%</td><td className="num">±{Number(row.tolerance_pp).toLocaleString()}</td>
        <td className="num">{row.drift_pp === null ? '—' : formatPoints(Number(row.drift_pp), { signed: true, decimals: 2, unit: false })}</td>
        <td className="num">{formatCurrency(row.drift_amount)}</td>
        <td>{row.has_unpriced ? 'Missing quote' : row.outside_tolerance === null ? 'Unavailable' : row.outside_tolerance ? 'Outside tolerance' : 'Within tolerance'}</td>
      </tr>)}</tbody>
    </table></div>}
    {data.coverage.unpriced_count > 0 && <p className="hint">Missing quotes are excluded from the priced book. Dollar drift is unavailable for a category with an unpriced holding.</p>}
  </section>
}

function TargetForm({ formRoot, data, owner, saving, setSaving, onSaved, onCancel, onUndoFailed, onClassify, unclassifiedCount, unsaved, onUnsavedChange }: {
  formRoot: RefObject<HTMLDivElement | null>
  data: AllocationData; owner: OwnerScope
  saving: Saving; setSaving: (saving: Saving) => void
  onSaved: () => void; onCancel: () => void; onUndoFailed: () => void
  onClassify?: () => void; unclassifiedCount: number
  /** The editor's word for "closing now would lose typed targets", which this form reports (onUnsavedChange). */
  unsaved: boolean
  onUnsavedChange: (unsaved: boolean) => void
}) {
  useEffect(() => {
    // Reveal the first target's cell even when the complete target table is taller than the viewport.
    // In the dialog, a form seeded afresh while it is open (a set saved since: the key) does so here, as
    // every mount did inline; a form mounted as the dialog opens still waits in the hidden holder at
    // this point, and the open reveals it (openEditor).
    const root = formRoot.current
    if (root === null || root.closest('[hidden]') !== null) return
    revealEditor(root.querySelector('tbody input')?.closest('td') ?? root)
  }, [formRoot])
  const saved = data.draft_target_set ?? data.target_set
  const [seeded] = useState<AllocationTarget[]>(() => {
    const initial = [...(saved?.targets ?? [])]
    // Unclassified is never SEEDED (spec §13): it is a gap to close, not a category to hold a
    // weight. A row a user saved earlier is theirs to keep or Remove.
    for (const slice of data.slices) if (!slice.is_unknown && !initial.some((row) => row.key === slice.key)) {
      initial.push({ key: slice.key, target_pct: '0', tolerance_pp: '0' })
    }
    return initial
  })
  const [rows, setRows] = useState<AllocationTarget[]>(seeded)
  // The share of the priced book with no classification — from the coverage figures, so it is
  // right whether or not an Unclassified slice is in the list.
  // Asset class only (P2 review round 1): "classify them first" points at the Security
  // classifications card, which sets an asset class — it closes no gap on any other dimension.
  const unknownShare = data.by === 'asset_class'
    && Number(data.coverage.unknown_market_value) > 0 && Number(data.total_market_value) > 0
    ? Number(data.coverage.unknown_market_value) / Number(data.total_market_value)
    : null
  const [category, setCategory] = useState('')
  const busy = saving !== null
  // What a close would lose is measured from the rows the form opened on — the saved targets and a zero row
  // for each slice they leave out — which its first render's state holds: a close starts the next form from
  // them again (2026-12-09 dialog polish spec §4.2, §5). The seeded zero rows are no change of the reader's.
  // A save moves it to the rows it sent, so the dialog that save closes says nothing of changes just saved.
  const [baseline, setBaseline] = useState(rows)
  const changed = !busy && !sameTargets(rows, baseline)
  // Up to the editor, before paint, so a close asked for after a keystroke reads that keystroke; false again
  // once this form is gone.
  useLayoutEffect(() => {
    onUnsavedChange(changed)
    return () => onUnsavedChange(false)
  }, [onUnsavedChange, changed])
  const [error, setError] = useState<string | null>(null)
  const toast = useToast()
  const totalUnits = rows.reduce((sum, row) => sum + (percentageUnits(row.target_pct) ?? 0), 0)
  const valid = rows.every((row) => percentageUnits(row.target_pct) !== null && percentageUnits(row.tolerance_pp) !== null)
  const choices = data.by === 'asset_class' ? ASSET_CLASSES : data.by === 'geography' ? GEOGRAPHIES
    : data.by === 'type' ? { etf: 'ETF', mutual_fund: 'Mutual fund', stock: 'Stock', private: 'Private' } : null
  const patch = (key: string, field: 'target_pct' | 'tolerance_pp', value: string) => {
    setRows((current) => current.map((row) => row.key === key ? { ...row, [field]: value } : row))
  }
  async function save(state: 'draft' | 'active') {
    if (!valid || (state === 'active' && totalUnits !== 1_000_000)) return
    if (busy) return
    setSaving(state); setError(null)
    try {
      const result = await saveAllocationTargets(data.by, owner, state, rows)
      setBaseline(rows)
      const batchId = result.headers.get('X-Change-Batch')
      toast.success(state === 'active' ? 'Allocation targets activated' : 'Target draft saved', batchId ? {
        action: { label: 'Undo', onAction: () => undoBatch(batchId).then(onSaved).catch((err) => {
          toast.error(errorDetail(err))
          onUndoFailed()
        }) },
      } : undefined)
      onSaved()
    } catch (err) { setError(errorDetail(err)) } finally { setSaving(null) }
  }
  return <div ref={formRoot} className="allocation-target-form" onChangeCapture={() => setError(null)}>
    <p className="hint">Save an unfinished draft at any total. Activate at exactly 100%. Tolerance is in percentage points: a 40% target with 5 pp tolerance allows 35–45%.</p>
    {unknownShare !== null && <p className="hint allocation-classify-hint">
      <span>Unclassified holdings are {formatPct(unknownShare, { signed: false })} of the priced book — classify them first.</span>
      {onClassify && unclassifiedCount > 0 && <ClassifyButton count={unclassifiedCount} onClick={onClassify} className="button" />}
    </p>}
    <div className="holdings-scroll"><table className="port-table">
      <thead><tr><th scope="col">Category</th><th scope="col">Target (%)</th><th scope="col">Tolerance (pp)</th><th /></tr></thead>
      <tbody>{rows.map((row) => <tr key={row.key}>
        <th scope="row">{allocationLabel(row.key, data.by)}</th>
        <td><input className="field-input" inputMode="decimal" aria-label={`${allocationLabel(row.key, data.by)} target percent`}
          value={row.target_pct} onChange={(event) => patch(row.key, 'target_pct', event.target.value)} /></td>
        <td><input className="field-input" inputMode="decimal" aria-label={`${allocationLabel(row.key, data.by)} tolerance percentage points`}
          value={row.tolerance_pp} onChange={(event) => patch(row.key, 'tolerance_pp', event.target.value)} /></td>
        <td><button className="button" aria-label={`Remove ${allocationLabel(row.key, data.by)} target`} disabled={busy}
          onClick={() => { setError(null); setRows((current) => current.filter((r) => r.key !== row.key)) }}>Remove</button></td>
      </tr>)}</tbody>
    </table></div>
    <div className="allocation-add-target">
      <label>Add category {choices ? <select className="field-input" value={category} onChange={(e) => setCategory(e.target.value)}>
        <option value="">Choose a category</option>
        {Object.entries(choices).filter(([key]) => !rows.some((r) => r.key === key))
          .map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select> : <input className="field-input" value={category} maxLength={100} onChange={(e) => setCategory(e.target.value)} />}</label>
      <button className="button" disabled={!category.trim() || rows.some((r) => r.key === category.trim()) || rows.length >= 100 || busy}
        onClick={() => { setError(null); setRows((current) => [...current, { key: category.trim(), target_pct: '0', tolerance_pp: '0' }]); setCategory('') }}>Add</button>
    </div>
    <p aria-live="polite">Total: <strong>{(totalUnits / 10_000).toLocaleString(undefined, { maximumFractionDigits: 4 })}%</strong>
      {totalUnits !== 1_000_000 ? ' · Needs 100% to activate' : ' · Ready to activate'}</p>
    {!valid && <p role="alert" className="error-banner">Use numbers from 0 to 100 with up to four decimal places.</p>}
    {error && <p role="alert" className="error-banner">{error}</p>}
    {/* The dialog's foot: Close editor is the name the trigger carried while the editor was open
        inline (spec D18); it holds while a save is on the wire, as × and Escape do. */}
    <div className="form-actions dialog-foot">
      <BusyButton className="button" busy={saving === 'draft'} inert={busy && saving !== 'draft'} disabled={!valid} onClick={() => void save('draft')}>Save draft</BusyButton>
      <BusyButton className="button" busy={saving === 'active'} inert={busy && saving !== 'active'} disabled={!valid || totalUnits !== 1_000_000} successLabel="Activated" onClick={() => void save('active')}>Activate targets</BusyButton>
      <BusyButton className="button" inert={busy} onClick={onCancel}>Close editor</BusyButton>
      {/* SaveStatus's dirty line, beside Save (2026-12-09 dialog polish spec §5): this editor has no save state
          of its own to say it. It reads the editor's word, the one its dialog is given, so the two agree. */}
      {unsaved && <span className="save-status save-status-dirty">Unsaved changes</span>}
    </div>
  </div>
}
