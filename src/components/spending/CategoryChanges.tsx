import { useState } from 'react'
import type { CategoryMover } from '../../utils/spending'
import { formatCurrency } from '../../utils/format'
import Segmented from '../shell/Segmented'

type Basis = 'deltaPrior' | 'deltaAvg' | 'deltaBudget'
export default function CategoryChanges({ rows, names, month, prior, status, onPick }: {
  rows: CategoryMover[]
  names: Map<number, string>
  month: string
  prior: string
  status: (string | null)[]
  onPick: (id: number) => void
}) {
  const [basis, setBasis] = useState<Basis>('deltaPrior')
  const [expanded, setExpanded] = useState(false)
  const review = status.slice(0, basis === 'deltaPrior' ? 2 : 1).filter(Boolean).join(' · ')
  const comparable = rows.flatMap(row => {
    const delta = row[basis]
    return delta === null ? [] : [{ ...row, cents: Math.round(delta * 100) }]
  }).sort((a, b) => Math.abs(b.cents) - Math.abs(a.cents))
  const scale = Math.abs(comparable[0]?.cents ?? 0) || 1
  const displayed = expanded ? comparable : comparable.slice(0, 6)
  const sign = (cents: number) => (cents > 0 ? '+' : '') + formatCurrency(cents / 100 || 0)
  return <>
    <div className="change-tools">
      <strong>{month}</strong>
      <Segmented variant="toggle" size="sm" ariaLabel="Compare spending against"
        options={[{ value: 'deltaPrior', label: `vs ${prior}` }, { value: 'deltaAvg', label: 'vs 12-mo avg' }, { value: 'deltaBudget', label: 'vs budget' }]}
        value={basis} onChange={setBasis} />
    </div>
    {review && <p className="drill-hint">{review}</p>}
    {displayed.length === 0 ? <p className="empty-note">No comparable entries for this period and baseline.</p> : <>
      <div className="change-row change-heading"><span>Category</span><span aria-hidden="true">−&emsp;0&emsp;+</span><span>Change</span></div>
      {displayed.map(r => <button type="button" className="change-row" key={r.categoryId} onClick={() => onPick(r.categoryId)}>
        <span>{names.get(r.categoryId)}<small>{formatCurrency(r.value)}</small></span>
        <span className="change-axis" aria-hidden="true"><i style={{
          width: `${49 * Math.abs(r.cents) / scale}%`,
          ...(r.cents < 0 ? { right: '50%', background: 'var(--chart-2)' } : { left: '50%' }),
        }} /></span>
        <span className="num">{sign(r.cents)}</span>
      </button>)}
      <div className="change-tools"><strong>Net across {displayed.length} shown</strong>
        <strong className="num">{sign(displayed.reduce((v, r) => v + r.cents, 0))}</strong></div>
      {comparable.length > 6 && <button className="button" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}>
        {expanded ? 'Show top six' : `Show all ${comparable.length}`}
      </button>}
      <p className="drill-hint">Select a category to see its history. {rows.length - comparable.length > 0 &&
        `${rows.length - comparable.length} entered categories lack a matching baseline.`}</p>
    </>}
  </>
}
