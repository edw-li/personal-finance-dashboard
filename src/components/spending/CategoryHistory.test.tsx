import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import CategoryHistory from './CategoryHistory'
import type { SpendingMatrix } from '../../types/api'

// 2026-12-16 secondary tabs §6.2: the inspector the Budgets card and the History tab share carries a new
// selection — the same elements take the new category's figures, so the browser can move them. Invented
// figures and names.
const matrix: SpendingMatrix = {
  months: ['2026-01-01', '2026-02-01', '2026-03-01'],
  categories: [
    { id: 1, name: 'Groceries', slug: 'groceries', sort_order: 1, is_active: true, kind: 'living' },
    { id: 2, name: 'Travel', slug: 'travel', sort_order: 2, is_active: true, kind: 'living' },
  ],
  series: [
    { category_id: 1, values: ['200.00', '400.00', '300.00'], budgets: ['350.00', '350.00', '350.00'] },
    { category_id: 2, values: ['1000.00', null, '1250.00'], budgets: [null, null, '1000.00'] },
  ],
  totals: ['1200.00', '400.00', '1550.00'],
  net_pay: [null, null, null],
  savings_rate: [null, null, null],
  four_pct_rule: [null, null, null],
  total_budget: ['350.00', '350.00', '1350.00'],
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function view(categoryId: number) {
  return <CategoryHistory matrix={matrix} categoryId={categoryId} index={2} onInspect={() => {}} />
}

it('keeps the month bars, their buttons and the headline as the same elements across categories', () => {
  const { rerender } = render(view(1))
  const detail = screen.getByLabelText('Category detail')
  const buttons = within(detail).getAllByRole('button')
  const bars = Array.from(detail.querySelectorAll<HTMLElement>('.category-track i'))
  const headline = detail.querySelector('strong') as HTMLElement
  expect(bars.map(bar => bar.style.width)).toEqual(['50%', '100%', '75%'])
  rerender(view(2))
  expect(within(detail).getAllByRole('button')).toHaveLength(buttons.length)
  within(detail).getAllByRole('button').forEach((button, i) => expect(button).toBe(buttons[i]))
  const after = Array.from(detail.querySelectorAll<HTMLElement>('.category-track i'))
  after.forEach((bar, i) => expect(bar).toBe(bars[i]))
  // A missing month is an empty bar, still the same element.
  expect(after.map(bar => bar.style.width)).toEqual(['80%', '0%', '100%'])
  expect(detail.querySelector('strong')).toBe(headline)
})

it('rolls the headline figure, reading the one string as before', () => {
  const { rerender } = render(view(1))
  const headline = screen.getByLabelText('Category detail').querySelector('strong') as HTMLElement
  expect(headline.textContent).toBe('$300.00')
  expect(headline.querySelector('.figure-ink')).not.toBeNull()
  // Drawn at the size it was: the cents and the sign do not step back as a stat tile's do.
  expect(headline.querySelector('.is-quiet')).toBeNull()
  rerender(view(2))
  expect(headline.textContent).toBe('$1,250.00')
  expect(headline.querySelector('.figure-text')?.textContent).toBe('$1,250.00')
})

it('says every note it said before', () => {
  const { rerender } = render(view(1))
  const detail = screen.getByLabelText('Category detail')
  expect(within(detail).getByRole('heading', { name: 'Groceries · Mar 2026' })).toBeTruthy()
  expect(within(detail).getByText('$50.00 under budget')).toBeTruthy()
  expect(within(detail).getByText('Limit $350.00 · since Jan 2026')).toBeTruthy()
  rerender(view(2))
  expect(within(detail).getByRole('heading', { name: 'Travel · Mar 2026' })).toBeTruthy()
  expect(within(detail).getByText('$250.00 over budget').classList.contains('delta-negative')).toBe(true)
  expect(within(detail).getByText('Limit $1,000.00 · since Mar 2026')).toBeTruthy()
  expect(within(detail).getByText('Missing')).toBeTruthy()
})

it('cross-fades the title and the notes that changed, and nothing on first paint', () => {
  const { rerender } = render(view(1))
  const detail = screen.getByLabelText('Category detail')
  expect(detail.querySelectorAll('.is-crossfading')).toHaveLength(0)
  rerender(view(2))
  const fading = Array.from(detail.querySelectorAll('.is-crossfading'), el => el.textContent)
  expect(fading).toEqual(['Travel · Mar 2026', '$250.00 over budget', 'Limit $1,000.00 · since Mar 2026'])
})

it('changes at once under reduced motion', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }))
  const { rerender } = render(view(1))
  rerender(view(2))
  expect(screen.getByLabelText('Category detail').querySelectorAll('.is-crossfading')).toHaveLength(0)
})
