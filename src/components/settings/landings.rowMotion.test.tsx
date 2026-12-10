import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountOut, CategoryOut, PersonOut } from '../../types/api'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { armGrowIn } from '../feedback/rowMotion'
import AccountsCard from './AccountsCard'
import CategoriesCard from './CategoriesCard'

// The inline landings arm the grow on an add (2026-12-09 dialog polish spec §9.1, D46). The real row
// motion, watched: jsdom has no element.animate, so it would arm and move nothing anyway.
vi.mock('../feedback/rowMotion', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../feedback/rowMotion')>()
  return { ...actual, armGrowIn: vi.fn(actual.armGrowIn) }
})
vi.mock('../../api/netWorth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/netWorth')>()),
  fetchAccounts: vi.fn(),
  createAccount: vi.fn(),
  updateAccount: vi.fn(),
}))
vi.mock('../../api/spending', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/spending')>()),
  fetchCategories: vi.fn(),
  createCategory: vi.fn(),
  updateCategory: vi.fn(),
}))
import { createAccount, fetchAccounts, updateAccount } from '../../api/netWorth'
import { createCategory, fetchCategories, updateCategory } from '../../api/spending'

const PEOPLE: PersonOut[] = [{ id: 1, name: 'Robin', is_primary: true }]

function account(id: number, name: string, group: AccountOut['group'], sortOrder: number): AccountOut {
  return {
    id, name, slug: name.toLowerCase().replace(/ /g, '-'), group, sort_order: sortOrder, is_active: true,
    is_component: false, parent_account_id: null, person_id: null,
  }
}

function category(id: number, name: string, sortOrder: number): CategoryOut {
  return { id, name, slug: name.toLowerCase(), sort_order: sortOrder, is_active: true, kind: 'living' }
}

// Two groups, so the new cash account lands at the end of the first group, above the second's rows.
const CHECKING = account(30, 'Harbor Checking', 'cash', 1)
const BROKERAGE = account(31, 'Meridian Brokerage', 'taxable', 2)
const SAVINGS = account(36, 'Harbor Savings', 'cash', 3)
const PANTRY = category(40, 'Pantry', 1)
const COMMUTE = category(41, 'Commute', 2)
const STREAMING = category(46, 'Streaming', 3)

/** What the finder an add armed answered at the moment it was armed: null, the row not drawn yet. */
let atArm: Element | null | undefined
beforeEach(() => {
  atArm = undefined
  vi.mocked(armGrowIn).mockClear()
  vi.mocked(armGrowIn).mockImplementation((find) => {
    atArm = typeof find === 'string' ? document.querySelector(find) : find()
    return () => {}
  })
  // jsdom implements no scrollBy (a landing's reveal may ask for one).
  window.scrollBy = vi.fn()
})
afterEach(() => {
  cleanup()
  vi.mocked(armGrowIn).mockReset()
  vi.resetAllMocks()
})

/** The finder the one armed grow was given. */
function armedFinder(): () => Element | null {
  expect(vi.mocked(armGrowIn)).toHaveBeenCalledTimes(1)
  const [find] = vi.mocked(armGrowIn).mock.calls[0]
  if (typeof find === 'string') throw new Error('expected a finder function')
  return find
}

const settingsRow = (card: 'accounts' | 'categories', id: number) =>
  document.querySelector(`#${card} [data-settings-row="${id}"]`)

describe('Settings › Accounts: a new account grows in (dialog polish spec §9.1)', () => {
  const renderCard = () => render(<DetailPanelProvider><AccountsCard people={PEOPLE} /></DetailPanelProvider>)

  it('arms the grow before the reload draws the new row, with a finder that answers that row', async () => {
    vi.mocked(fetchAccounts).mockResolvedValue([CHECKING, BROKERAGE])
    vi.mocked(createAccount).mockResolvedValue(SAVINGS)
    renderCard()
    await screen.findByRole('table', { name: 'Net-worth accounts' })
    fireEvent.click(screen.getByRole('button', { name: /^\+ New account/ }))
    vi.mocked(fetchAccounts).mockResolvedValue([CHECKING, SAVINGS, BROKERAGE])
    const dialog = screen.getByRole('dialog', { name: 'New account' })
    fireEvent.change(within(dialog).getByLabelText('Account name'), { target: { value: 'Harbor Savings' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add account' }))
    await waitFor(() => expect(settingsRow('accounts', 36)).not.toBeNull())
    const find = armedFinder()
    expect(atArm).toBeNull()
    expect(find()).toBe(settingsRow('accounts', 36))
  })

  it('arms nothing for an edit', async () => {
    vi.mocked(fetchAccounts).mockResolvedValue([CHECKING, BROKERAGE])
    vi.mocked(updateAccount).mockResolvedValue({ ...CHECKING, name: 'Harbor Checking (joint)' })
    renderCard()
    await screen.findByRole('table', { name: 'Net-worth accounts' })
    fireEvent.click(screen.getByRole('button', { name: 'Edit Harbor Checking' }))
    vi.mocked(fetchAccounts).mockResolvedValue([{ ...CHECKING, name: 'Harbor Checking (joint)' }, BROKERAGE])
    fireEvent.change(screen.getByLabelText('Account name'), { target: { value: 'Harbor Checking (joint)' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save account' }))
    await waitFor(() => expect(updateAccount).toHaveBeenCalledTimes(1))
    await screen.findByRole('button', { name: 'Edit Harbor Checking (joint)' })
    await act(async () => {})
    expect(vi.mocked(armGrowIn)).not.toHaveBeenCalled()
  })
})

describe('Settings › Categories: a new category grows in (dialog polish spec §9.1)', () => {
  const renderCard = () => render(<DetailPanelProvider><CategoriesCard /></DetailPanelProvider>)

  it('arms the grow before the reload draws the new row, with a finder that answers that row', async () => {
    vi.mocked(fetchCategories).mockResolvedValue([PANTRY, COMMUTE])
    vi.mocked(createCategory).mockResolvedValue(STREAMING)
    renderCard()
    await screen.findByRole('table')
    fireEvent.click(screen.getByRole('button', { name: /^\+ New category/ }))
    vi.mocked(fetchCategories).mockResolvedValue([PANTRY, COMMUTE, STREAMING])
    const dialog = screen.getByRole('dialog', { name: 'New category' })
    fireEvent.change(within(dialog).getByLabelText('Category name'), { target: { value: 'Streaming' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add category' }))
    await waitFor(() => expect(settingsRow('categories', 46)).not.toBeNull())
    const find = armedFinder()
    expect(atArm).toBeNull()
    expect(find()).toBe(settingsRow('categories', 46))
  })

  it('arms nothing for an edit', async () => {
    vi.mocked(fetchCategories).mockResolvedValue([PANTRY, COMMUTE])
    vi.mocked(updateCategory).mockResolvedValue({ ...PANTRY, name: 'Pantry staples' })
    renderCard()
    await screen.findByRole('table')
    fireEvent.click(screen.getByRole('button', { name: 'Edit Pantry' }))
    vi.mocked(fetchCategories).mockResolvedValue([{ ...PANTRY, name: 'Pantry staples' }, COMMUTE])
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Pantry staples' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save category' }))
    await waitFor(() => expect(updateCategory).toHaveBeenCalledTimes(1))
    await screen.findByRole('button', { name: 'Edit Pantry staples' })
    await act(async () => {})
    expect(vi.mocked(armGrowIn)).not.toHaveBeenCalled()
  })
})
