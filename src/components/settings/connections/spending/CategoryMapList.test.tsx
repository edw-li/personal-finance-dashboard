import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../../api/client'

vi.mock('../../../../api/spendingFeed', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../api/spendingFeed')>()),
  putCategoryMap: vi.fn(),
}))
import { putCategoryMap, type CategoryMapRow } from '../../../../api/spendingFeed'
import CategoryMapList from './CategoryMapList'
import { CATEGORIES, mapRow, spending } from './spendingFixtures.testing'

// How Plaid's categories become the reader's (spending-from-transactions spec §10.3). Invented names.

function mount(rows: CategoryMapRow[] = spending().category_map, onSaved = vi.fn()) {
  const view = render(<CategoryMapList rows={rows} categories={CATEGORIES} onSaved={onSaved} />)
  return { ...view, onSaved }
}

const open = () => {
  const details = document.querySelector('details') as HTMLDetailsElement
  details.open = true
  fireEvent(details, new Event('toggle'))
  return details
}
const select = (label: string) => screen.getByRole('combobox', { name: `Where Plaid’s ${label} goes` }) as HTMLSelectElement
const rowOf = (pfc: string) => document.querySelector(`[data-pfc="${pfc}"]`) as HTMLElement

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('CategoryMapList — the list', () => {
  it('is closed by default and titled with its count', () => {
    mount()
    const details = document.querySelector('details') as HTMLDetailsElement
    expect(details.open).toBe(false)
    expect(details.querySelector('summary')?.textContent).toBe('How Plaid’s categories become yours · 3')
  })

  it('groups the rows under each primary in words, with the detailed half and its count', () => {
    mount()
    open()
    const table = screen.getByRole('table', { name: 'How Plaid’s categories become yours' })
    expect(within(table).getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual([
      'Food and drink', 'Rent and utilities',
    ])
    const cells = (row: Element) => [...row.querySelectorAll('td')].slice(0, 2).map((cell) => cell.textContent)
    expect([...table.querySelectorAll('[data-pfc]')].map(cells)).toEqual([
      ['Groceries', '96 transactions'],
      ['Restaurant', '40 transactions'],
      ['Water', '3 transactions'],
    ])
  })

  it('offers the active categories in order, then take-home, not counted, and ask me each time', () => {
    mount()
    open()
    const choice = select('Food and drink · Groceries')
    expect([...choice.options].map((option) => option.textContent)).toEqual([
      'Groceries', 'Dining', 'Bills', 'Take-home pay', 'Not counted', 'Ask me each time',
    ])
    expect(choice.selectedOptions[0].textContent).toBe('Groceries')
    expect(select('Rent and utilities · Water').selectedOptions[0].textContent).toBe('Ask me each time')
  })

  it('still shows a retired category as the row’s value, and a removed one as removed', () => {
    mount([
      mapRow({ category_id: 8 }),
      mapRow({ pfc: 'FOOD_AND_DRINK_COFFEE', label: 'Food and drink · Coffee', category_id: 99 }),
    ])
    open()
    const retired = select('Food and drink · Groceries')
    expect(retired.selectedOptions[0].textContent).toBe('Old Hobbies')
    expect([...retired.options].map((option) => option.textContent)).toEqual([
      'Old Hobbies', 'Groceries', 'Dining', 'Bills', 'Take-home pay', 'Not counted', 'Ask me each time',
    ])
    expect(select('Food and drink · Coffee').selectedOptions[0].textContent).toBe('A removed category')
    // A retired category is offered only to the row that holds it.
    expect([...select('Food and drink · Coffee').options].map((option) => option.textContent)).not.toContain('Old Hobbies')
  })

  it('shows take-home and not counted as the row’s value', () => {
    mount([
      mapRow({ pfc: 'INCOME_SALARY', primary: 'INCOME', primary_label: 'Income', label: 'Income · Salary', target: 'take_home', category_id: null }),
      mapRow({ pfc: 'TRANSFER_IN_DEPOSIT', primary: 'TRANSFER_IN', primary_label: 'Transfer in', label: 'Transfer in · Deposit', target: 'not_counted', category_id: null }),
    ])
    open()
    expect(select('Income · Salary').selectedOptions[0].textContent).toBe('Take-home pay')
    expect(select('Transfer in · Deposit').selectedOptions[0].textContent).toBe('Not counted')
  })

  it('says Suggested beside a row still as suggested, and nothing beside one the reader chose', () => {
    mount()
    open()
    expect(within(rowOf('FOOD_AND_DRINK_GROCERIES')).getByText('Suggested')).toBeTruthy()
    expect(within(rowOf('FOOD_AND_DRINK_RESTAURANT')).queryByText('Suggested')).toBeNull()
  })
})

describe('CategoryMapList — saved on change', () => {
  it('sends a category and hands the answer back', async () => {
    const answer = mapRow({ category_id: 5, chosen_by: 'you' })
    vi.mocked(putCategoryMap).mockResolvedValue(answer)
    const { onSaved } = mount()
    open()
    fireEvent.change(select('Food and drink · Groceries'), { target: { value: 'category:5' } })
    await waitFor(() => expect(putCategoryMap).toHaveBeenCalledWith('FOOD_AND_DRINK_GROCERIES', { target: 'category', category_id: 5 }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(answer))
    expect(select('Food and drink · Groceries').closest('tr')?.hasAttribute('data-flash')).toBe(true)
  })

  it('sends take-home, not counted and ask me each time without a category', async () => {
    vi.mocked(putCategoryMap).mockImplementation(async (pfc, body) => mapRow({ pfc, ...body, chosen_by: 'you' }))
    mount()
    open()
    fireEvent.change(select('Food and drink · Restaurant'), { target: { value: 'take_home' } })
    await waitFor(() => expect(putCategoryMap).toHaveBeenLastCalledWith('FOOD_AND_DRINK_RESTAURANT', { target: 'take_home', category_id: null }))
    fireEvent.change(select('Rent and utilities · Water'), { target: { value: 'not_counted' } })
    await waitFor(() => expect(putCategoryMap).toHaveBeenLastCalledWith('RENT_AND_UTILITIES_WATER', { target: 'not_counted', category_id: null }))
    fireEvent.change(select('Food and drink · Groceries'), { target: { value: 'ask' } })
    await waitFor(() => expect(putCategoryMap).toHaveBeenLastCalledWith('FOOD_AND_DRINK_GROCERIES', { target: null, category_id: null }))
  })

  it('takes Suggested away as soon as the reader chooses, before the answer comes', () => {
    vi.mocked(putCategoryMap).mockReturnValue(new Promise(() => {}))
    mount()
    open()
    fireEvent.change(select('Food and drink · Groceries'), { target: { value: 'category:6' } })
    expect(within(rowOf('FOOD_AND_DRINK_GROCERIES')).queryByText('Suggested')).toBeNull()
  })

  it('saves a suggested row even when the reader picks the value it already had: the choice is theirs now', async () => {
    vi.mocked(putCategoryMap).mockResolvedValue(mapRow({ chosen_by: 'you' }))
    mount()
    open()
    const choice = select('Food and drink · Groceries')
    // Away and back while the first save is out: the latest is the suggested value itself.
    let answer: (row: CategoryMapRow) => void = () => {}
    vi.mocked(putCategoryMap).mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    fireEvent.change(choice, { target: { value: 'category:5' } })
    fireEvent.change(choice, { target: { value: 'category:4' } })
    answer(mapRow({ category_id: 5, chosen_by: 'you' }))
    await waitFor(() => expect(putCategoryMap).toHaveBeenCalledTimes(2))
    expect(vi.mocked(putCategoryMap).mock.calls[1]).toEqual(['FOOD_AND_DRINK_GROCERIES', { target: 'category', category_id: 4 }])
  })

  it('keeps one save in flight per row, the latest choice winning, the select never disabled', async () => {
    let answer: (row: CategoryMapRow) => void = () => {}
    vi.mocked(putCategoryMap)
      .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
      .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    mount()
    open()
    const choice = select('Food and drink · Groceries')
    choice.focus()
    fireEvent.change(choice, { target: { value: 'category:5' } })
    fireEvent.change(choice, { target: { value: 'not_counted' } })
    fireEvent.change(choice, { target: { value: 'category:6' } })
    expect(putCategoryMap).toHaveBeenCalledTimes(1)
    expect(choice.disabled).toBe(false)
    expect(document.activeElement).toBe(choice)
    expect(choice.value).toBe('category:6')
    answer(mapRow({ category_id: 5, chosen_by: 'you' }))
    await waitFor(() => expect(putCategoryMap).toHaveBeenCalledTimes(2))
    expect(vi.mocked(putCategoryMap).mock.calls[1]).toEqual(['FOOD_AND_DRINK_GROCERIES', { target: 'category', category_id: 6 }])
    const row = rowOf('FOOD_AND_DRINK_GROCERIES')
    expect(row.hasAttribute('data-flash')).toBe(false)
    answer(mapRow({ category_id: 6, chosen_by: 'you' }))
    await waitFor(() => expect(row.hasAttribute('data-flash')).toBe(true))
    expect(document.activeElement).toBe(choice)
  })

  it('puts the select back on a refusal and says why beside it', async () => {
    vi.mocked(putCategoryMap).mockRejectedValue(new ApiError('That category no longer exists.', 422, 'category_unknown'))
    const { onSaved } = mount()
    open()
    const choice = select('Food and drink · Groceries')
    fireEvent.change(choice, { target: { value: 'category:5' } })
    const refusal = await screen.findByRole('alert')
    expect(refusal.textContent).toBe('That category no longer exists.')
    expect(choice.value).toBe('category:4')
    expect(choice.getAttribute('aria-describedby')).toBe(refusal.id)
    expect(rowOf('FOOD_AND_DRINK_GROCERIES').hasAttribute('data-flash')).toBe(false)
    // Refused, the row is still as suggested.
    expect(within(rowOf('FOOD_AND_DRINK_GROCERIES')).getByText('Suggested')).toBeTruthy()
    expect(onSaved).not.toHaveBeenCalled()
  })
})
