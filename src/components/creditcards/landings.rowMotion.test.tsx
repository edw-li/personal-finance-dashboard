import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CreditCardOut, RewardCategoryOut } from '../../types/api'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { armGrowIn } from '../feedback/rowMotion'
import ToastProvider from '../ToastProvider'
import CardsPanel from './CardsPanel'
import CategoriesPanel from './CategoriesPanel'

// The inline landings arm the grow on an add (2026-12-09 dialog polish spec §9.1, D46). The real row
// motion, watched: jsdom has no element.animate, so it would arm and move nothing anyway.
vi.mock('../feedback/rowMotion', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../feedback/rowMotion')>()
  return { ...actual, armGrowIn: vi.fn(actual.armGrowIn) }
})
vi.mock('../../api/creditCards', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/creditCards')>()),
  createCreditCard: vi.fn(),
  updateCreditCard: vi.fn(),
  createRewardCategory: vi.fn(),
  updateRewardCategory: vi.fn(),
}))
import { createCreditCard, createRewardCategory, updateCreditCard, updateRewardCategory } from '../../api/creditCards'

const PEOPLE = [{ id: 1, name: 'Robin', is_primary: true }]

function card(id: number, name: string, sortOrder: number): CreditCardOut {
  return {
    id, name, slug: name.toLowerCase().replace(/ /g, '-'), annual_fee: '0.00', rewards_currency: 'cash',
    point_value_cents: '1.0000', primary_holder: null, authorized_users: null, opened_on: null,
    is_active: true, account_id: null, person_id: 1, notes: null, sort_order: sortOrder, credits: [],
    current_limit: null, limit_events: [],
  }
}

function category(id: number, name: string, sortOrder: number): RewardCategoryOut {
  return {
    id, name, slug: name.toLowerCase(), sort_order: sortOrder, is_active: true, annual_spend: null,
    spending_category_id: null, pinned_card_id: null,
  }
}

const HARBOR = card(1, 'Harbor Cash', 0)
const MERIDIAN = card(2, 'Meridian Miles', 1)
const AURORA = card(7, 'Aurora Rewards', 2)
const PANTRY = category(21, 'Pantry', 0)
const COMMUTE = category(22, 'Commute', 1)
const STREAMING = category(27, 'Streaming', 2)

/** The panel as the page mounts it, its reload handing down `next` (the list as the server has it after
 *  the save). */
function Roster({ next }: { next: CreditCardOut[] }) {
  const [cards, setCards] = useState([HARBOR, MERIDIAN])
  return (
    <ToastProvider>
      <DetailPanelProvider>
        <CardsPanel cards={cards} accounts={[]} people={PEOPLE} onChanged={() => setCards(next)} />
      </DetailPanelProvider>
    </ToastProvider>
  )
}

function Categories({ next }: { next: RewardCategoryOut[] }) {
  const [categories, setCategories] = useState([PANTRY, COMMUTE])
  return (
    <ToastProvider>
      <DetailPanelProvider>
        <CategoriesPanel
          categories={categories}
          cards={[HARBOR, MERIDIAN]}
          spendingCategories={[]}
          suggested={new Map()}
          enteredMonths={new Map()}
          onChanged={() => setCategories(next)}
        />
      </DetailPanelProvider>
    </ToastProvider>
  )
}

/** What the finder an add armed answered at the moment it was armed: null, the row not drawn yet. */
let atArm: Element | null | undefined
beforeEach(() => {
  atArm = undefined
  vi.mocked(armGrowIn).mockClear()
  vi.mocked(armGrowIn).mockImplementation((find) => {
    atArm = typeof find === 'string' ? document.querySelector(find) : find()
    return () => {}
  })
})
afterEach(() => {
  cleanup()
  vi.mocked(armGrowIn).mockReset()
  for (const write of [createCreditCard, updateCreditCard, createRewardCategory, updateRewardCategory]) {
    vi.mocked(write).mockReset()
  }
})

/** The finder the one armed grow was given. */
function armedFinder(): () => Element | null {
  expect(vi.mocked(armGrowIn)).toHaveBeenCalledTimes(1)
  const [find] = vi.mocked(armGrowIn).mock.calls[0]
  if (typeof find === 'string') throw new Error('expected a finder function')
  return find
}

describe('the card roster: a new card grows in (dialog polish spec §9.1)', () => {
  it('arms the grow before the reload draws the new row, with a finder that answers that row', async () => {
    vi.mocked(createCreditCard).mockResolvedValue(AURORA)
    render(<Roster next={[HARBOR, MERIDIAN, AURORA]} />)
    fireEvent.click(screen.getByRole('button', { name: '+ New card' }))
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'Aurora Rewards' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add card' }))
    await waitFor(() => expect(document.getElementById('card-row-7')).not.toBeNull())
    const find = armedFinder()
    expect(atArm).toBeNull()
    expect(find()).toBe(document.getElementById('card-row-7'))
  })

  it('arms nothing for an edit: the row is already there', async () => {
    vi.mocked(updateCreditCard).mockResolvedValue({ ...HARBOR, notes: 'Travel card' })
    render(<Roster next={[{ ...HARBOR, notes: 'Travel card' }, MERIDIAN]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit Harbor Cash' }))
    fireEvent.change(screen.getByLabelText('Card notes'), { target: { value: 'Travel card' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save card' }))
    await waitFor(() => expect(updateCreditCard).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await act(async () => {})
    expect(vi.mocked(armGrowIn)).not.toHaveBeenCalled()
  })
})

describe('Categories & weights: a new category grows in (dialog polish spec §9.1)', () => {
  it('arms the grow before the reload draws the new row, with a finder that answers that row', async () => {
    vi.mocked(createRewardCategory).mockResolvedValue(STREAMING)
    render(<Categories next={[PANTRY, COMMUTE, STREAMING]} />)
    fireEvent.click(screen.getByRole('button', { name: '+ New category' }))
    const dialog = screen.getByRole('dialog', { name: 'New category' })
    fireEvent.change(within(dialog).getByLabelText('Category name'), { target: { value: 'Streaming' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add category' }))
    await waitFor(() => expect(document.getElementById('reward-category-row-27')).not.toBeNull())
    const find = armedFinder()
    expect(atArm).toBeNull()
    expect(find()).toBe(document.getElementById('reward-category-row-27'))
  })

  it('arms nothing for an edit', async () => {
    vi.mocked(updateRewardCategory).mockResolvedValue({ ...PANTRY, name: 'Pantry staples' })
    render(<Categories next={[{ ...PANTRY, name: 'Pantry staples' }, COMMUTE]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit Pantry' }))
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Pantry staples' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save category' }))
    await waitFor(() => expect(updateRewardCategory).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await act(async () => {})
    expect(vi.mocked(armGrowIn)).not.toHaveBeenCalled()
  })
})
