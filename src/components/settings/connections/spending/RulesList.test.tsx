import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../../api/client'

vi.mock('../../../../api/spendingFeed', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../api/spendingFeed')>()),
  deleteSpendingRule: vi.fn(),
}))
import { deleteSpendingRule, type SpendingRule } from '../../../../api/spendingFeed'
import { ConfirmProvider } from '../../../feedback/confirm'
import ToastProvider from '../../../ToastProvider'
import { PEOPLE } from '../fixtures.testing'
import RulesList from './RulesList'
import { CATEGORIES, rule, spending } from './spendingFixtures.testing'

// The reader's rules (spending-from-transactions spec §10.4). Invented names only.

function mount(rules: SpendingRule[] = spending().rules, onRemoved = vi.fn(async () => {})) {
  const view = render(
    <ToastProvider>
      <ConfirmProvider>
        <RulesList rules={rules} categories={CATEGORIES} people={PEOPLE} onRemoved={onRemoved} />
      </ConfirmProvider>
    </ToastProvider>,
  )
  return { ...view, onRemoved }
}

const details = () => document.querySelector('details.connections-spending-part') as HTMLDetailsElement

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('RulesList — the rules in words', () => {
  it('is closed by default and titled with its count', () => {
    mount()
    expect(details().open).toBe(false)
    expect(details().querySelector('summary')?.textContent).toBe('Your rules · 2')
  })

  it('says each rule in words with how many transactions it places', () => {
    mount([
      rule(),
      rule({ id: 4, match: 'text', pattern: 'city water', label: 'city water', category_id: 6, transactions: 1 }),
      rule({ id: 5, label: 'Example Corp Payroll', pattern: 'example corp payroll', target: 'take_home', category_id: null, person_id: 1, transactions: 0 }),
      rule({ id: 6, label: 'Example Gym', pattern: 'example gym', category_id: 99 }),
      rule({ id: 7, label: 'Example Transfer', pattern: 'example transfer', target: 'not_counted', category_id: null, person_id: 42 }),
    ])
    const table = screen.getByRole('table', { name: 'Your rules' })
    const cells = (row: Element) => [...row.querySelectorAll('td')].slice(0, 2).map((cell) => cell.textContent)
    expect([...table.querySelectorAll('[data-rule]')].map(cells)).toEqual([
      ['Example Market → Groceries', '31 transactions'],
      ['Description contains “city water” → Bills', '1 transaction'],
      ['Example Corp Payroll → Take-home pay, Alex', 'No transactions'],
      ['Example Gym → a removed category', '31 transactions'],
      ['Example Transfer → Not counted', '31 transactions'],
    ])
  })

  it('says where rules come from when there are none, with no table', () => {
    mount([])
    expect(details().querySelector('summary')?.textContent).toBe('Your rules · 0')
    expect(screen.queryByRole('table', { name: 'Your rules' })).toBeNull()
    expect(within(details()).getByText(
      'No rules yet. When you place a transaction, the dashboard offers to do the same with the others like it.',
    )).toBeTruthy()
  })
})

describe('RulesList — Remove', () => {
  it('keeps Remove in the row’s kebab, asks beside it, removes, says so and has the card read again', async () => {
    vi.mocked(deleteSpendingRule).mockResolvedValue(undefined)
    const { onRemoved } = mount()
    const remove = screen.getByRole('button', { name: 'Remove the rule for Example Market' })
    const kebab = remove.closest('.row-actions-group')?.querySelector<HTMLElement>('[data-row-more]') as HTMLElement
    expect(kebab.getAttribute('aria-label')).toBe('More actions for Example Market → Groceries')
    expect(remove.closest('.row-action-menu')).not.toBeNull()
    fireEvent.click(remove)
    expect(await screen.findByText('Remove the rule for Example Market?')).toBeTruthy()
    expect(screen.getByText('The transactions it places go back to Plaid’s categories, or wait for you.')).toBeTruthy()
    expect(deleteSpendingRule).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Remove rule' }))
    await waitFor(() => expect(deleteSpendingRule).toHaveBeenCalledWith(3))
    expect(await screen.findByText('Removed the rule for Example Market')).toBeTruthy()
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1))
  })

  it('names a description rule by its words in quotes', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Remove the rule for “city water”' }))
    expect(await screen.findByText('Remove the rule for “city water”?')).toBeTruthy()
  })

  it('removes nothing when the question is turned down, and hands the caret back to the kebab', async () => {
    mount()
    const remove = screen.getByRole('button', { name: 'Remove the rule for Example Market' })
    const kebab = remove.closest('.row-actions-group')?.querySelector<HTMLElement>('[data-row-more]') as HTMLElement
    kebab.focus()
    fireEvent.click(remove)
    await screen.findByText('Remove the rule for Example Market?')
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByText('Remove the rule for Example Market?')).toBeNull())
    expect(document.activeElement).toBe(kebab)
    expect(deleteSpendingRule).not.toHaveBeenCalled()
  })

  it('says a refusal and still has the card read again', async () => {
    vi.mocked(deleteSpendingRule).mockRejectedValue(new ApiError('Not Found', 404))
    const { onRemoved } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'Remove the rule for Example Market' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove rule' }))
    expect(await screen.findByText('Not Found')).toBeTruthy()
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1))
  })
})
