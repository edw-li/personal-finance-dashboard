import type { ReactNode } from 'react'
import type { SpendingMatrix } from '../../types/api'
import { formatCurrency, formatMonth } from '../../utils/format'
import { parseFigure, type Figure } from '../figure'
import RollingFigure from '../RollingFigure'
import { budgetSinceIndex } from './budgetMonth'
import { useCrossFade } from './useCrossFade'

/** The headline as RollingFigure draws it, at the size it has always been: the sign rides in the lead, so
 *  the sign and the cents do not step back as a stat tile's do. */
function plainFigure(text: string): Figure | null {
  const figure = parseFigure(text)
  return figure === null ? null : { ...figure, lead: figure.lead + figure.currency, currency: '' }
}

/**
 * One category's month and the five before it — the Budgets card's inspector and the History tab's.
 *
 * 2026-12-16 secondary tabs §6.2: a new selection carries. The elements stay, and take the new figures: the
 * headline rolls (RollingFigure), the month bars tween to their lengths (they are keyed by month, which a
 * new category does not change), and the title and the notes cross-fade (useCrossFade). Each restarts from
 * where it stands, so the latest selection wins; under reduced motion everything lands at once.
 */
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
  const budget = series?.budgets[index] ?? null
  const since = series && budgetSinceIndex(series.budgets, index)
  const value = series?.values[index] ?? null
  const gap = budget === null || value === null ? null : Math.round((Number(value) - Number(budget)) * 100) / 100
  const title = `${category?.name ?? ''} · ${month === undefined ? '' : formatMonth(month)}`
  const verdict = gap === null ? null : gap === 0 ? 'At budget' : formatCurrency(Math.abs(gap)) + (gap > 0 ? ' over budget' : ' under budget')
  const limit = (budget === null ? 'No budget in force' : 'Limit ' + formatCurrency(budget))
    + (since != null ? ' · since ' + formatMonth(matrix.months[since]) : '')
  const titleRef = useCrossFade<HTMLHeadingElement>(title)
  const verdictRef = useCrossFade<HTMLDivElement>(verdict ?? '')
  const limitRef = useCrossFade<HTMLParagraphElement>(limit)
  if (!category || !month) return null
  const headline = value === null ? 'No entry' : formatCurrency(value)
  const figure = plainFigure(headline)
  const from = Math.max(0, index - 5)
  const months = matrix.months.slice(from, index + 1).map((key, i) => ({
    key, amount: series?.values[from + i] ?? null,
  }))
  const scale = Math.max(1, ...months.map(m => Math.abs(Number(m.amount))))
  return (
    <aside className="category-history" aria-label="Category detail">
      <div aria-live="polite">
        <h3 ref={titleRef}>{title}</h3>
        <strong>{figure === null ? headline : <RollingFigure figure={figure} text={headline} still={false} />}</strong>
        {partial && <span className="badge">{partial}</span>}
        {verdict !== null && <div ref={verdictRef} className={gap !== null && gap > 0 ? 'delta-negative' : ''}>{verdict}</div>}
        <p ref={limitRef} className="drill-hint">{limit}</p>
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
