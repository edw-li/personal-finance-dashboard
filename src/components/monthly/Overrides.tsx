import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Pencil, ChevronUp } from 'lucide-react'
import { canonicalAmount, isAmount } from '../../utils/amount'
import { formatCurrency } from '../../utils/format'
import type { PersonOut } from '../../types/api'
import AmountInput from '../AmountInput'
import { amountKey, committed, flowsKey } from './parts'
import TakeHomeInputs from './TakeHomeInputs'
import { takeHomeStatus } from './takeHome'
import type { Drawer } from './useEntryMode'
import type { FlowsBoxes } from './spendingSources'
import './Overrides.css'

type Trigger = { id: string; 'aria-expanded': boolean; onClick: () => void }

export function ReviewValue({ value, original, name, trigger, disabled, allowBlank }: {
  value: string; original?: string; name: string; trigger: Trigger; disabled?: boolean; allowBlank?: boolean
}) {
  const changed = original !== undefined && amountKey(original) !== amountKey(value)
  const delta = changed && isAmount(value) && isAmount(original) ? committed(value) - committed(original) : null
  const description = trigger.id + '-value'
  return <button type="button" {...trigger} className="review-value" disabled={disabled}
    aria-label={`Edit ${name} for this month`} aria-describedby={description}>
    <span id={description}>
      <strong>{isAmount(value) ? formatCurrency(committed(value)) : allowBlank && !value.trim() ? '—' : 'Check amount'}</strong>
      {changed && <small>Draft{delta !== null && Math.round(delta * 100) !== 0 ? ` · ${delta > 0 ? '+' : ''}${formatCurrency(delta)}` : ''}</small>}
    </span>
    {trigger['aria-expanded'] ? <ChevronUp size={15} /> : <Pencil size={15} />}
  </button>
}

function Override({ drawer, title, children, context, invalid, apply }: {
  drawer: Drawer; title: string; children: ReactNode; context?: ReactNode; invalid: boolean; apply: () => void
}) {
  const clip = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = clip.current
    if (!node || drawer.folding) return
    const field = node.querySelector('input')
    field?.focus({ preventScroll: true })
    const frame = requestAnimationFrame(() => {
      const footer = node.closest('[data-entry-scope]')?.querySelector('.monthly-actions')
      const floor = window.innerHeight - (footer?.getBoundingClientRect().height ?? 0) - 18
      const top = node.getBoundingClientRect().top
      const hidden = top + node.scrollHeight - floor
      if (hidden > 0 && top > 120) window.scrollBy({
        top: Math.min(hidden, top - 120), behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [drawer.folding])
  return <div className="monthly-override" inert={drawer.folding} aria-hidden={drawer.folding || undefined} data-folding={drawer.folding || undefined}
    onKeyDownCapture={e => {
      if (e.nativeEvent.isComposing) return
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); drawer.close() }
      if (e.target instanceof HTMLInputElement && (e.key === 'Enter' && !e.shiftKey || (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's')) {
        e.preventDefault()
        e.stopPropagation()
        if (!invalid) apply()
      }
    }}>
    <div className="override-clip" ref={clip}>
      <div className="override-body">
        <div className="override-context"><strong>{title}</strong>{context}</div>
        <div className="override-inputs">
          {children}
          {drawer.blocked && <small role="alert">Apply your edit to the draft or cancel it before moving on.</small>}
          <div className="override-actions">
            <button type="button" className="button" onClick={drawer.close}>Cancel</button>
            <button type="button" className="button button-primary" disabled={invalid} onClick={apply}>Apply to draft</button>
          </div>
        </div>
      </div>
    </div>
  </div>
}

// Reopening during the fold must not revive a cancelled value. Keep the old
// contents visible during the exit, then start a new edit from the live row.
function useLocalEdit<T>(drawer: Drawer) {
  const [state, set] = useState<{ folding: boolean; value?: T }>({ folding: drawer.folding })
  if (state.folding !== drawer.folding) set({ folding: drawer.folding, value: drawer.folding ? state.value : undefined })
  return [state.value, (value: T) => { set({ folding: false, value }); drawer.dirty() }] as const
}

export function AmountOverride({ drawer, title, name, value, original, source, sourceName, notes, onApply }: {
  drawer: Drawer; title: string; name: string; value: string; original?: string
  source?: string | null; sourceName?: string; notes?: boolean; onApply: (v: string) => void
}) {
  const [typed, change] = useLocalEdit<string>(drawer)
  const draft = typed ?? value
  const invalid = !notes && !isAmount(draft)
  const diff = !notes && !invalid && original !== undefined && isAmount(original) ? committed(draft) - committed(original) : null
  return <Override drawer={drawer} title={title} invalid={invalid} apply={() => {
    if (notes || amountKey(draft) !== amountKey(value)) onApply(notes ? draft : canonicalAmount(draft))
    drawer.close()
  }} context={<>
    {source != null && isAmount(source) && <button type="button" className="text-button" onClick={() => change(source)}>
      Use {formatCurrency(source)} from {sourceName}
    </button>}
    {original !== undefined && (notes || amountKey(original) !== amountKey(source ?? '')) && (notes ? original !== draft : amountKey(original) !== amountKey(draft)) &&
      <button type="button" className="text-button" onClick={() => change(original)}>
        Restore {notes ? 'original note' : formatCurrency(original)}
      </button>}
  </>}>
    <label>{name}
      {diff !== null && Math.round(diff * 100) !== 0 && <small>{diff > 0 ? '+' : ''}{formatCurrency(diff)} vs original</small>}
      {notes ? <input className="field-input" value={draft} onChange={e => change(e.target.value)} /> :
        <AmountInput value={draft} onValueChange={change} aria-label={name} aria-invalid={invalid} />}
    </label>
    {invalid && <small role="alert">Enter a valid amount. Use 0 for zero.</small>}
  </Override>
}

export type Pay = Pick<FlowsBoxes, 'netPay' | 'netPayByPerson'>

export function PayOverride({ drawer, monthName, people, pay, original, fromDeposits, onApply, allowClear = true }: {
  drawer: Drawer; monthName: string; people: PersonOut[]; pay: Pay; original?: Pay; fromDeposits: Pay | null
  onApply: (next: Pay) => void; allowClear?: boolean
}) {
  const [edited, change] = useLocalEdit<Pay>(drawer)
  const draft = edited ?? pay
  const sameSource = original && fromDeposits && flowsKey({ ...original, amounts: {} }) === flowsKey({ ...fromDeposits, amounts: {} })
  const ids = people.map(p => p.id)
  const split = ids.length > 1 || (ids.length > 0 && draft.netPayByPerson !== undefined)
  const invalid = (draft.netPay.trim() === '' ? !allowClear : !isAmount(draft.netPay) || committed(draft.netPay) < 0)
    || (draft.netPayByPerson !== undefined && !takeHomeStatus(draft.netPayByPerson, ids).valid)
  return <Override drawer={drawer} title={`Override take-home pay for ${monthName}`} invalid={invalid}
    apply={() => { onApply(draft); drawer.close() }} context={<>
      <small>Saving ends automatic updates to spending and pay for {monthName} only. Future months keep their rules.</small>
      {fromDeposits && <button type="button" className="text-button" onClick={() => change(fromDeposits)}>Use {formatCurrency(fromDeposits.netPay)} from deposits</button>}
      {original && !sameSource && <button type="button" className="text-button" onClick={() => change(original)}>Restore original pay</button>}
    </>}>
    {split ? <TakeHomeInputs people={people} amounts={draft.netPayByPerson} total={draft.netPay} autoFocus={false} allowClear={allowClear} disabled={false}
      onChange={next => change({ netPayByPerson: next, netPay: takeHomeStatus(next, ids).total })}
      onClearLegacy={() => change({ netPay: '' })} /> :
      <label>Household take-home
        <AmountInput value={draft.netPay} aria-invalid={invalid} onValueChange={v => change({ netPay: v })} />
      </label>}
    {invalid && <small role="alert">Enter non-negative take-home pay for each person, including 0 for no pay.</small>}
  </Override>
}
