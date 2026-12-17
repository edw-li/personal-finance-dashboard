import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ComparisonPicker from './ComparisonPicker'

// Invented accounts only.
const OPTIONS = [
  { id: 1, name: 'Alpha Checking', color: 'var(--chart-1)' },
  { id: 2, name: 'Beta Savings', color: 'var(--chart-2)' },
  { id: 3, name: 'Gamma Brokerage' },
]

afterEach(cleanup)

describe('ComparisonPicker', () => {
  it('draws the chips, the count and Clear by default (Spending’s picker)', () => {
    const onChange = vi.fn()
    render(<ComparisonPicker noun="account" options={OPTIONS} selected={[1, 2]} limit={3} onChange={onChange} />)
    const group = screen.getByRole('group', { name: 'Accounts to compare' })
    expect(within(group).getByRole('status').textContent).toBe('2 of 3 selected')
    expect(within(group).getByRole('button', { name: 'Alpha Checking', pressed: true })).toBeTruthy()
    fireEvent.click(within(group).getByRole('button', { name: 'Clear selection' }))
    expect(onChange).toHaveBeenLastCalledWith([])
  })

  // 2026-12-16 secondary tabs spec §2: Net worth reads its selection out under the chart, so its
  // picker is the finder and the replace dialog alone.
  it('with chips={false}, renders the finder alone: no chips, no count, no Clear, no second group', () => {
    const onChange = vi.fn()
    render(<ComparisonPicker noun="account" options={OPTIONS} selected={[1]} limit={3} onChange={onChange} chips={false} />)
    expect(screen.queryByRole('group', { name: 'Accounts to compare' })).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Alpha Checking' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Clear selection' })).toBeNull()
    const search = screen.getByRole('searchbox', { name: 'Search accounts' })
    fireEvent.change(search, { target: { value: 'gam' } })
    fireEvent.click(screen.getByRole('button', { name: 'Gamma Brokerage' }))
    expect(onChange).toHaveBeenLastCalledWith([1, 3])
  })

  it('with chips={false}, still asks which account to replace at the limit', () => {
    const onChange = vi.fn()
    render(<ComparisonPicker noun="account" options={OPTIONS} selected={[1, 2]} limit={2} onChange={onChange} chips={false} />)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search accounts' }), { target: { value: 'gam' } })
    fireEvent.click(screen.getByRole('button', { name: 'Gamma Brokerage · Replace…' }))
    fireEvent.click(screen.getByRole('button', { name: 'Replace Beta Savings' }))
    expect(onChange).toHaveBeenLastCalledWith([1, 3])
  })
})
