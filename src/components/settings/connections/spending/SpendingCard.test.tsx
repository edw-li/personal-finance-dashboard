import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../../api/client'

vi.mock('../../../../api/spendingFeed', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../api/spendingFeed')>()),
  fetchSpendingFeed: vi.fn(),
  putSpendingAccount: vi.fn(),
  putCategoryMap: vi.fn(),
  deleteSpendingRule: vi.fn(),
  fetchSpendingCompare: vi.fn(),
}))
vi.mock('../../../../api/spending', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../api/spending')>()),
  fetchCategories: vi.fn(),
}))
import { fetchCategories } from '../../../../api/spending'
import {
  deleteSpendingRule,
  fetchSpendingCompare,
  fetchSpendingFeed,
  putCategoryMap,
  putSpendingAccount,
  type SpendingFeedOverview,
} from '../../../../api/spendingFeed'
import { ConfirmProvider } from '../../../feedback/confirm'
import ToastProvider from '../../../ToastProvider'
import { PEOPLE } from '../fixtures.testing'
import SpendingCard from './SpendingCard'
import { CATEGORIES, compareMonth, feed, feedAccount, mapRow, spending } from './spendingFixtures.testing'

// The Connections page's Spending card (spending-from-transactions spec §10) in each state, from a
// stubbed GET /connections/spending. Invented institutions, categories and figures only.

function tree(refreshKey: number) {
  return (
    <MemoryRouter>
      <ToastProvider>
        <ConfirmProvider>
          <SpendingCard people={PEOPLE} refreshKey={refreshKey} />
        </ConfirmProvider>
      </ToastProvider>
    </MemoryRouter>
  )
}

const card = () => document.getElementById('spending') as HTMLElement
const head = () => card().querySelector('.connections-spending-head') as HTMLElement

beforeEach(() => {
  vi.mocked(fetchSpendingFeed).mockResolvedValue(spending())
  vi.mocked(fetchCategories).mockResolvedValue(CATEGORIES)
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('SpendingCard — the card', () => {
  it('stands as a card of its own, eyebrow Spending, read once on mount with the categories', async () => {
    render(tree(1))
    expect(card().tagName).toBe('SECTION')
    expect(card().className).toContain('card span-12')
    expect(within(card()).getByRole('heading', { level: 2 }).textContent).toBe('Spending')
    expect(card().getAttribute('aria-labelledby')).toBe(within(card()).getByRole('heading', { level: 2 }).id)
    await screen.findByRole('table', { name: 'Which accounts count as spending' })
    expect(fetchSpendingFeed).toHaveBeenCalledTimes(1)
    expect(fetchCategories).toHaveBeenCalledTimes(1)
  })

  it('reads itself again when the page’s overview is read again, and not otherwise', async () => {
    const view = render(tree(1))
    await screen.findByRole('table', { name: 'Which accounts count as spending' })
    view.rerender(tree(1))
    expect(fetchSpendingFeed).toHaveBeenCalledTimes(1)
    vi.mocked(fetchSpendingFeed).mockResolvedValue(spending({ counts: { transactions: 700, unplaced: 0, unplaced_months: [] } }))
    view.rerender(tree(2))
    await waitFor(() => expect(fetchSpendingFeed).toHaveBeenCalledTimes(2))
    expect(await within(card()).findByText(/700 read so far/)).toBeTruthy()
  })

  it('says a failed read in the house sentence with a retry, and reads again on it', async () => {
    vi.mocked(fetchSpendingFeed).mockRejectedValueOnce(new ApiError('Not available', 503))
    render(tree(1))
    const banner = await within(card()).findByRole('alert')
    expect(banner.textContent).toMatch(/^Couldn't load the spending settings — the server had a problem \(HTTP 503\)/)
    fireEvent.click(within(banner).getByRole('button', { name: 'Retry the spending settings' }))
    await screen.findByRole('table', { name: 'Which accounts count as spending' })
    expect(fetchSpendingFeed).toHaveBeenCalledTimes(2)
  })

  it('keeps what it had when a later read fails, and says it may be earlier', async () => {
    const view = render(tree(1))
    await screen.findByRole('table', { name: 'Which accounts count as spending' })
    vi.mocked(fetchSpendingFeed).mockRejectedValueOnce(new ApiError('Not available', 503))
    view.rerender(tree(2))
    expect(await within(card()).findByText(/the spending card may be showing earlier data/)).toBeTruthy()
    expect(screen.getByRole('table', { name: 'Which accounts count as spending' })).toBeTruthy()
  })

  it('applies only the newest read when two cross', async () => {
    let first: (value: SpendingFeedOverview) => void = () => {}
    vi.mocked(fetchSpendingFeed)
      .mockImplementationOnce(() => new Promise((resolve) => { first = resolve }))
      .mockResolvedValueOnce(spending({ counts: { transactions: 900, unplaced: 0, unplaced_months: [] } }))
    const view = render(tree(1))
    view.rerender(tree(2))
    expect(await within(card()).findByText(/900 read so far/)).toBeTruthy()
    first(spending({ counts: { transactions: 5, unplaced: 0, unplaced_months: [] } }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(within(card()).queryByText(/ 5 read so far/)).toBeNull()
  })
})

describe('SpendingCard — the head (§10.1)', () => {
  it('says what counts, what is read and what needs a category, with the way to it', async () => {
    render(tree(1))
    await screen.findByRole('table', { name: 'Which accounts count as spending' })
    expect(head().textContent).toBe(
      'Transactions from 2 accounts count as spending; 654 read so far, back to Jan 3, 2025. 12 transactions need a category. Place them →',
    )
    expect(within(head()).getByRole('link', { name: 'Place them →' }).getAttribute('href')).toBe(
      '/spending?section=transactions&month=2026-11-01&state=unplaced',
    )
  })

  it('offers no way to place anything when nothing needs it', async () => {
    vi.mocked(fetchSpendingFeed).mockResolvedValue(spending({ counts: { transactions: 654, unplaced: 0, unplaced_months: [] } }))
    render(tree(1))
    await screen.findByRole('table', { name: 'Which accounts count as spending' })
    expect(head().textContent).toBe('Transactions from 2 accounts count as spending; 654 read so far, back to Jan 3, 2025.')
    expect(within(card()).queryByRole('link', { name: /Place/ })).toBeNull()
  })

  it('says when no linked account counts, and still lists the accounts to switch one on', async () => {
    vi.mocked(fetchSpendingFeed).mockResolvedValue(spending({
      active: false,
      accounts: [feedAccount(9, { default_counts: false, name: 'Rainy Day Savings', mask: '5555', subtype: 'savings', counts: false })],
      counts: { transactions: 12, unplaced: 0, unplaced_months: [] },
    }))
    render(tree(1))
    await screen.findByRole('table', { name: 'Which accounts count as spending' })
    expect(head().textContent).toBe('No linked account counts as spending yet.')
    expect(screen.getByRole('checkbox', { name: 'Example Bank · Rainy Day Savings ··5555 counts as spending' })).toBeTruthy()
  })

  it('says what it would do, with no tables, before any bank or card login is linked', async () => {
    vi.mocked(fetchSpendingFeed).mockResolvedValue(spending({
      active: false, accounts: [], feeds: [], category_map: [], rules: [],
      counts: { transactions: 0, unplaced: 0, unplaced_months: [] },
    }))
    render(tree(1))
    expect(await within(card()).findByText(
      'Once a bank or card login is linked, the dashboard reads its transactions each day, puts each one in your categories, and on the 5th fills in last month’s spending for you to confirm.',
    )).toBeTruthy()
    expect(within(card()).queryByRole('table')).toBeNull()
    expect(card().querySelector('details')).toBeNull()
  })

  it('says history is still arriving while the first read is under way', async () => {
    vi.mocked(fetchSpendingFeed).mockResolvedValue(spending({
      active: false,
      accounts: [feedAccount(7, { transactions: 0, oldest_on: null, newest_on: null })],
      feeds: [feed({ status: 'waiting', read_at: null })],
      category_map: [],
      rules: [],
      counts: { transactions: 0, unplaced: 0, unplaced_months: [] },
    }))
    render(tree(1))
    await screen.findByRole('table', { name: 'Which accounts count as spending' })
    expect(head().textContent).toBe('Transactions from 1 account count as spending; none read yet.')
    expect(within(card()).getByText('History still arriving')).toBeTruthy()
  })

  it('says a login that does not share transactions, and a feed that failed', async () => {
    vi.mocked(fetchSpendingFeed).mockResolvedValue(spending({
      accounts: [
        feedAccount(7, { connection_id: 2 }),
        feedAccount(11, { connection_id: 5, institution_name: 'Example Card Co', name: 'Card', mask: '2222', transactions: 0, oldest_on: null }),
      ],
      feeds: [
        feed({ connection_id: 2, detail: 'Example Bank could not be reached.' }),
        feed({ connection_id: 5, institution_name: 'Example Card Co', status: 'none', detail: 'This login does not share transactions.' }),
      ],
    }))
    render(tree(1))
    await screen.findByRole('table', { name: 'Which accounts count as spending' })
    expect(within(card()).getByText('Example Bank could not be reached.')).toBeTruthy()
    expect(within(card()).getByText('This login does not share transactions')).toBeTruthy()
  })
})

describe('SpendingCard — its parts and its writes', () => {
  it('carries the three disclosures, closed, titled with their counts', async () => {
    render(tree(1))
    await screen.findByRole('table', { name: 'Which accounts count as spending' })
    const summaries = [...card().querySelectorAll('details > summary')].map((summary) => summary.textContent)
    expect(summaries).toEqual([
      'How Plaid’s categories become yours · 3',
      'Your rules · 2',
      'How it compares with what you entered',
    ])
    expect([...card().querySelectorAll('details')].every((details) => !details.open)).toBe(true)
  })

  it('leaves the category list out until a transaction has produced one', async () => {
    vi.mocked(fetchSpendingFeed).mockResolvedValue(spending({ category_map: [] }))
    render(tree(1))
    await screen.findByRole('table', { name: 'Which accounts count as spending' })
    const summaries = [...card().querySelectorAll('details > summary')].map((summary) => summary.textContent)
    expect(summaries).toEqual(['Your rules · 2', 'How it compares with what you entered'])
  })

  it('offers only active categories, and names rules from the categories and people it holds', async () => {
    vi.mocked(fetchSpendingFeed).mockResolvedValue(spending({
      rules: [mapRuleForAlex()],
    }))
    render(tree(1))
    await screen.findByRole('table', { name: 'Which accounts count as spending' })
    const choice = screen.getByRole('combobox', { name: 'Where Plaid’s Food and drink · Groceries goes' }) as HTMLSelectElement
    expect([...choice.options].map((option) => option.textContent)).not.toContain('Old Hobbies')
    expect(within(card()).getByText('Example Corp Payroll → Take-home pay, Alex')).toBeTruthy()
  })

  it('reads itself again after the account switch is saved, showing the answer at once', async () => {
    vi.mocked(putSpendingAccount).mockResolvedValue(feedAccount(9, { default_counts: false, name: 'Rainy Day Savings', mask: '5555', subtype: 'savings', counts: true, by_default: false }))
    render(tree(1))
    const checkbox = await screen.findByRole('checkbox', { name: 'Example Bank · Rainy Day Savings ··5555 counts as spending' }) as HTMLInputElement
    vi.mocked(fetchSpendingFeed).mockReturnValue(new Promise(() => {}))
    fireEvent.click(checkbox)
    await waitFor(() => expect(putSpendingAccount).toHaveBeenCalledWith(9, true))
    await waitFor(() => expect(fetchSpendingFeed).toHaveBeenCalledTimes(2))
    expect(checkbox.checked).toBe(true)
  })

  it('reads itself again after a list row is saved, showing the answer at once', async () => {
    vi.mocked(putCategoryMap).mockResolvedValue(mapRow({ category_id: 6, chosen_by: 'you' }))
    render(tree(1))
    const choice = await screen.findByRole('combobox', { name: 'Where Plaid’s Food and drink · Groceries goes' }) as HTMLSelectElement
    vi.mocked(fetchSpendingFeed).mockReturnValue(new Promise(() => {}))
    fireEvent.change(choice, { target: { value: 'category:6' } })
    await waitFor(() => expect(fetchSpendingFeed).toHaveBeenCalledTimes(2))
    expect(choice.value).toBe('category:6')
    const row = document.querySelector('[data-pfc="FOOD_AND_DRINK_GROCERIES"]') as HTMLElement
    expect(within(row).queryByText('Suggested')).toBeNull()
  })

  it('reads itself again after a rule is removed', async () => {
    vi.mocked(deleteSpendingRule).mockResolvedValue(undefined)
    render(tree(1))
    await screen.findByRole('table', { name: 'Which accounts count as spending' })
    vi.mocked(fetchSpendingFeed).mockResolvedValue(spending({ rules: [] }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove the rule for Example Market' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove rule' }))
    await waitFor(() => expect(fetchSpendingFeed).toHaveBeenCalledTimes(2))
    expect(await within(card()).findByText('Your rules · 0')).toBeTruthy()
  })
})

function mapRuleForAlex() {
  return {
    id: 5, match: 'merchant' as const, pattern: 'example corp payroll', label: 'Example Corp Payroll',
    target: 'take_home' as const, category_id: null, person_id: 1, transactions: 4,
  }
}

// The comparison follows the card's own writes (review finding 5): a switch, a list row or a removed
// rule moves what the transactions come to, so a comparison already read is read again — at once
// while it is open, on the next opening while it is closed — and the figures it had stay up while
// the new ones are on the way.
describe('SpendingCard — the comparison after the card’s own writes', () => {
  const comparison = () => card().querySelector('details.connections-compare') as HTMLDetailsElement
  const openCompare = () => {
    const element = comparison()
    element.open = true
    fireEvent(element, new Event('toggle'))
  }
  const closeCompare = () => {
    const element = comparison()
    element.open = false
    fireEvent(element, new Event('toggle'))
  }
  const groceriesCell = () =>
    (within(comparison()).getByRole('table', { name: 'Entered and from transactions, by month' })
      .querySelector('tbody tr td') as HTMLElement).textContent

  async function openWithFirstFigures() {
    vi.mocked(fetchSpendingCompare).mockResolvedValueOnce({ months: [compareMonth()] })
    render(tree(1))
    await screen.findByRole('table', { name: 'Which accounts count as spending' })
    openCompare()
    await waitFor(() => expect(groceriesCell()).toBe('$640.00 / $612.40, differs by $27.60'))
    expect(fetchSpendingCompare).toHaveBeenCalledTimes(1)
  }

  const later = () => compareMonth({ rows: [{ category_id: 4, entered: '640.00', feed: '640.00' }] })

  it('reads the open comparison again after the account switch is saved, keeping the old figures meanwhile', async () => {
    await openWithFirstFigures()
    let answer: (value: { months: ReturnType<typeof compareMonth>[] }) => void = () => {}
    vi.mocked(fetchSpendingCompare).mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    vi.mocked(putSpendingAccount).mockResolvedValue(feedAccount(9, { default_counts: false, name: 'Rainy Day Savings', mask: '5555', subtype: 'savings', counts: true, by_default: false }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Example Bank · Rainy Day Savings ··5555 counts as spending' }))
    await waitFor(() => expect(fetchSpendingCompare).toHaveBeenCalledTimes(2))
    // The re-read is out: the figures it had are still there, not a ghost.
    expect(groceriesCell()).toBe('$640.00 / $612.40, differs by $27.60')
    answer({ months: [later()] })
    await waitFor(() => expect(groceriesCell()).toBe('$640.00 / $640.00'))
  })

  it('reads the open comparison again after a list row is saved', async () => {
    await openWithFirstFigures()
    vi.mocked(fetchSpendingCompare).mockResolvedValueOnce({ months: [later()] })
    vi.mocked(putCategoryMap).mockResolvedValue(mapRow({ category_id: 6, chosen_by: 'you' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Where Plaid’s Food and drink · Groceries goes' }), {
      target: { value: 'category:6' },
    })
    await waitFor(() => expect(fetchSpendingCompare).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(groceriesCell()).toBe('$640.00 / $640.00'))
  })

  it('reads the open comparison again after a rule is removed', async () => {
    await openWithFirstFigures()
    vi.mocked(fetchSpendingCompare).mockResolvedValueOnce({ months: [later()] })
    vi.mocked(deleteSpendingRule).mockResolvedValue(undefined)
    fireEvent.click(screen.getByRole('button', { name: 'Remove the rule for Example Market' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove rule' }))
    await waitFor(() => expect(fetchSpendingCompare).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(groceriesCell()).toBe('$640.00 / $640.00'))
  })

  it('reads a closed comparison again on its next opening, not before', async () => {
    await openWithFirstFigures()
    closeCompare()
    vi.mocked(putSpendingAccount).mockResolvedValue(feedAccount(9, { default_counts: false, name: 'Rainy Day Savings', mask: '5555', subtype: 'savings', counts: true, by_default: false }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Example Bank · Rainy Day Savings ··5555 counts as spending' }))
    await waitFor(() => expect(putSpendingAccount).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(fetchSpendingFeed).toHaveBeenCalledTimes(2))
    expect(fetchSpendingCompare).toHaveBeenCalledTimes(1)
    vi.mocked(fetchSpendingCompare).mockResolvedValueOnce({ months: [later()] })
    openCompare()
    await waitFor(() => expect(fetchSpendingCompare).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(groceriesCell()).toBe('$640.00 / $640.00'))
    // Closing and opening with nothing new reads nothing.
    closeCompare()
    openCompare()
    expect(fetchSpendingCompare).toHaveBeenCalledTimes(2)
  })

  it('never reads a comparison that was never opened', async () => {
    render(tree(1))
    await screen.findByRole('table', { name: 'Which accounts count as spending' })
    vi.mocked(putSpendingAccount).mockResolvedValue(feedAccount(9, { counts: true }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Example Bank · Rainy Day Savings ··5555 counts as spending' }))
    await waitFor(() => expect(fetchSpendingFeed).toHaveBeenCalledTimes(2))
    expect(fetchSpendingCompare).not.toHaveBeenCalled()
  })
})

describe('SpendingCard — telling the page', () => {
  it('tells the page after each of its writes: a switch, a list row and a removed rule', async () => {
    const onChanged = vi.fn()
    render(
      <MemoryRouter>
        <ToastProvider>
          <ConfirmProvider>
            <SpendingCard people={PEOPLE} refreshKey={1} onChanged={onChanged} />
          </ConfirmProvider>
        </ToastProvider>
      </MemoryRouter>,
    )
    await screen.findByRole('table', { name: 'Which accounts count as spending' })
    expect(onChanged).not.toHaveBeenCalled()
    vi.mocked(putSpendingAccount).mockResolvedValue(feedAccount(9, { default_counts: false, name: 'Rainy Day Savings', mask: '5555', subtype: 'savings', counts: true, by_default: false }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Example Bank · Rainy Day Savings ··5555 counts as spending' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    vi.mocked(putCategoryMap).mockResolvedValue(mapRow({ category_id: 6, chosen_by: 'you' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Where Plaid’s Food and drink · Groceries goes' }), {
      target: { value: 'category:6' },
    })
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2))
    vi.mocked(deleteSpendingRule).mockResolvedValue(undefined)
    fireEvent.click(screen.getByRole('button', { name: 'Remove the rule for Example Market' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove rule' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(3))
  })
})
