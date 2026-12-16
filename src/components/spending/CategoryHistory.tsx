import type { ReactNode } from 'react'
import type { SpendingMatrix } from '../../types/api'
import { formatCurrency, formatMonth } from '../../utils/format'
import { budgetSinceIndex } from './budgetMonth'

export default function CategoryHistory({ matrix, categoryId, index, onInspect, children, partial }: {
  matrix: SpendingMatrix
  categoryId: number
  index: number
  partial?: string | null
  onInspect?: (id: number, month: string) => void
  children?: ReactNode
}) {
  const category = matrix.categories.find(c => c.id === categoryId)
  const series = matrix.series.find(s => s.category_id === categoryId)
  const month = matrix.months[index]
  if (!category || !month) return null
  const budget = series?.budgets[index] ?? null
  const since = series && budgetSinceIndex(series.budgets, index)
  const value = series?.values[index] ?? null
  const gap = budget === null || value === null ? null : Math.round((Number(value) - Number(budget)) * 100) / 100
  const from = Math.max(0, index - 5)
  const months = matrix.months.slice(from, index + 1).map((key, i) => ({
    key, amount: series?.values[from + i] ?? null,
  }))
  const scale = Math.max(1, ...months.map(m => Math.abs(Number(m.amount))))
  return (
    <aside className="category-history" aria-label="Category detail">
      <div aria-live="polite">
        <h3>{category.name} · {formatMonth(month)}</h3>
        <strong>{value === null ? 'No entry' : formatCurrency(value)}</strong>
        {partial && <span className="badge">{partial}</span>}
        {gap !== null && <div className={gap > 0 ? 'delta-negative' : ''}>
          {gap === 0 ? 'At budget' : formatCurrency(Math.abs(gap)) + (gap > 0 ? ' over budget' : ' under budget')}
        </div>}
        <p className="drill-hint">{budget === null ? 'No budget in force' : 'Limit ' + formatCurrency(budget)}
          {since != null && ' · since ' + formatMonth(matrix.months[since])}</p>
      </div>
      <div className="category-series" aria-label="Monthly spending">
        {months.map(({key, amount}) => {
          const body = <>
            <span>{formatMonth(key)}</span>
            <span className="category-track" aria-hidden="true"><i style={{width: Math.abs(Number(amount)) / scale * 100 + '%'}} /></span>
            <span>{amount === null ? 'Missing' : formatCurrency(amount)}</span>
          </>
          return onInspect
            ? <button key={key} type="button" aria-pressed={key === month} onClick={() => onInspect(categoryId, key)}>{body}</button>
            : <div key={key} className={key === month ? 'current' : ''}>{body}</div>
        })}
      </div>
      <div className="category-actions">{children}</div>
    </aside>
  )
}
