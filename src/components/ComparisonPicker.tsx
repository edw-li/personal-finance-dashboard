import { useRef, useState } from 'react'
import { Check, X } from 'lucide-react'
import Dialog from './dialog/Dialog'
import './comparisonPicker.css'

interface Choice {
  id: number
  name: string
  search?: string
  color?: string
}

export default function ComparisonPicker({ noun, options, selected, limit, onChange, replacement, onCancel, chips = true }: {
  noun: 'account' | 'category'
  options: Choice[]
  selected: number[]
  limit: number
  onChange: (ids: number[]) => void
  replacement?: number | null
  onCancel?: () => void
  /** false: the finder and the replace dialog only — no chip row, count or Clear. For a page that
   *  reads its selection out elsewhere (Net worth's Accounts to compare, 2026-12-16 secondary tabs
   *  spec §2); it is then no group of its own, the read-out is. */
  chips?: boolean
}) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState<number | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const picked = selected.flatMap(id => options.find(o => o.id === id) ?? [])
  const next = options.find(o => o.id === (replacement ?? pending))
  const matches = options.filter(o => !selected.includes(o.id) &&
    (o.name + ' ' + (o.search ?? '')).toLowerCase().includes(query.trim().toLowerCase()))
  const close = () => { setPending(null); onCancel?.() }
  const choose = (id: number) => {
    setOpen(false)
    setQuery('')
    input.current?.focus()
    if (selected.length === limit) setPending(id)
    else onChange([...selected, id])
  }
  const label = noun === 'account' ? 'Accounts to compare' : 'Categories to compare'
  return <div className={chips ? 'comparison-picker' : 'comparison-picker comparison-picker-bare'}
    {...(chips ? { role: 'group', 'aria-label': label } : {})}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false) }}
    onKeyDown={event => {
      if (event.key === 'Escape' && open) { event.stopPropagation(); setOpen(false); input.current?.focus() }
    }}>
    <div className="comparison-finder">
      <input className="field-input" type="search" ref={input} placeholder={`Find ${noun === 'account' ? 'an account' : 'a category'}`}
        aria-label={`Search ${noun === 'account' ? 'accounts' : 'categories'}`}
        value={query} onChange={e => { setQuery(e.target.value); setOpen(true) }}
        onClick={() => setOpen(true)} onKeyDown={e => {
          if (e.key === 'Enter' && matches.length) { e.preventDefault(); choose(matches[0].id) }
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); requestAnimationFrame(() =>
            input.current?.parentElement?.querySelector('button')?.focus()) }
        }} />
      {open && <div className="comparison-matches">
        {!matches.length && <span role="status">No other matches</span>}
        {matches.map(o => <button type="button" key={o.id} onClick={() => choose(o.id)}>
          {o.name}{selected.length === limit ? ' · Replace…' : ''}
        </button>)}
      </div>}
    </div>
    {chips && <>
    <span role="status">{picked.length} of {limit} selected</span>
    {picked.map(o => <button className="button comparison-pick" type="button" key={o.id} aria-label={o.name} aria-pressed="true"
      onClick={() => { onChange(selected.filter(id => id !== o.id)); input.current?.focus() }}>
      <span className="networth-drill-swatch" style={{ background: o.color }} aria-hidden="true" />
      {o.name}<X size={13} aria-hidden="true" />
    </button>)}
    {picked.length > 0 && <button type="button" className="button" onClick={() => { onChange([]); input.current?.focus() }}>Clear selection</button>}
    </>}
    <Dialog id={`replace-${noun}`} open={!!next} title={`Replace a ${noun}`} size="s" onClose={close}
      subtitle={`All ${limit} slots are in use. Choose which ${noun} to replace with ${next?.name ?? ''}.`}>
      <div className="comparison-picker">{picked.map(o => <button type="button" className="button" key={o.id}
        onClick={() => { if (next) onChange(selected.map(id => id === o.id ? next.id : id)); close() }}>
        <Check size={14} aria-hidden="true" /> Replace {o.name}
      </button>)}
      <button className="button" onClick={close}>Cancel</button></div>
    </Dialog>
  </div>
}
