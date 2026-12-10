import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { ApiError } from '../../api/client'
import {
  createCreditCard,
  createRewardCategory,
  updateCreditCard,
  updateRewardCategory,
} from '../../api/creditCards'
import ToastProvider from '../ToastProvider'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { installRealisticFocus } from '../../testing/realisticFocus'
import type { CreditCardOut, RewardCategoryOut } from '../../types/api'
import CardsPanel from './CardsPanel'
import CategoriesPanel from './CategoriesPanel'

vi.mock('../../api/creditCards', () => ({
  createCreditCard: vi.fn(),
  updateCreditCard: vi.fn(),
  updateCreditCardLogged: vi.fn(),
  deleteCreditCard: vi.fn(),
  reorderCreditCards: vi.fn(),
  createRewardCategory: vi.fn(),
  updateRewardCategory: vi.fn(),
  updateRewardCategoryLogged: vi.fn(),
  deleteRewardCategory: vi.fn(),
  reorderRewardCategories: vi.fn(),
}))
vi.mock('../../api/lifecycle', () => ({ undoBatch: vi.fn() }))

// "Discard draft" in the credit-cards page's two add forms (2026-12-09 dialog polish spec §5). Invented cards,
// people and figures only: the repository is public.

const PEOPLE = [{ id: 1, name: 'Robin', is_primary: true }]
const MERIDIAN: CreditCardOut = {
  id: 5, name: 'Meridian Rewards', slug: 'meridian-rewards', annual_fee: '95.00', rewards_currency: 'points',
  point_value_cents: '1.2500', primary_holder: null, authorized_users: null, opened_on: '2029-04-02',
  is_active: true, account_id: null, person_id: 1, notes: null, sort_order: 0, credits: [],
  current_limit: null, limit_events: [],
}
const TRAVEL: RewardCategoryOut = {
  id: 40, name: 'Travel', slug: 'travel', sort_order: 0, is_active: true,
  annual_spend: '2400.00', spending_category_id: null, pinned_card_id: null,
}

// Browser focus rules (2026-12-09 dialog surfaces, review decision I7): a parked form, or the page under a
// dialog, refuses the caret here as it does in a browser.
let restoreFocus: () => void = () => {}
beforeEach(() => {
  restoreFocus = installRealisticFocus()
})
afterEach(() => {
  cleanup()
  restoreFocus()
  vi.resetAllMocks()
})

/** A browser's click focuses the button it lands on; jsdom's does not. */
const press = (button: HTMLElement) => {
  button.focus()
  fireEvent.click(button)
}
const box = (id: string) => document.getElementById(id) as HTMLInputElement
const type = (id: string, value: string) => fireEvent.change(box(id), { target: { value } })
const footButtons = (dialog: HTMLElement) =>
  [...dialog.querySelector('.form-inset-foot')!.querySelectorAll('button')].map((b) => b.textContent)

describe('CardsPanel — Discard draft', () => {
  function renderCards(cards: CreditCardOut[] = []) {
    return render(
      <ToastProvider>
        <DetailPanelProvider>
          <CardsPanel cards={cards} accounts={[]} people={PEOPLE} onChanged={vi.fn()} />
        </DetailPanelProvider>
      </ToastProvider>,
    )
  }

  const slot = () => screen.getByRole('button', { name: /^\+ New card/ })
  const newCard = () => screen.getByRole('dialog', { name: 'New card' })
  const discard = () => within(newCard()).queryByRole('button', { name: 'Discard draft — new card' })

  it('shows after Close only while the add form holds a draft', () => {
    renderCards()
    fireEvent.click(slot())
    expect(discard()).toBeNull()

    type('card-name', 'Harbor Cash')
    expect(footButtons(newCard())).toEqual(['Add card', 'Close', 'Discard draft — new card'])
    type('card-name', '')
    expect(discard()).toBeNull()
  })

  it('empties the form, keeps the dialog open and puts the caret in Card name', () => {
    renderCards()
    fireEvent.click(slot())
    const dialog = newCard()
    type('card-name', 'Harbor Cash')
    type('card-annual-fee', '$49')
    type('card-point-value', '1.5')
    expect(slot().textContent).toBe('+ New card · draft kept')
    expect(within(dialog).getByText('Unsaved changes')).toBeTruthy()

    press(discard()!)

    expect(box('card-name').value).toBe('')
    expect(box('card-annual-fee').value).toBe('')
    expect(box('card-point-value').value).toBe('')
    expect(newCard()).toBe(dialog)
    expect(document.activeElement).toBe(box('card-name'))
    expect(discard()).toBeNull()
    expect(within(dialog).queryByText('Unsaved changes')).toBeNull()
    expect(slot().textContent).toBe('+ New card')
    expect(createCreditCard).not.toHaveBeenCalled()
  })

  it("clears the form's refusal and its save's", async () => {
    vi.mocked(createCreditCard).mockRejectedValue(new ApiError('A card by that name exists', 409))
    renderCards()
    fireEvent.click(slot())
    type('card-annual-fee', '49')
    fireEvent.click(within(newCard()).getByRole('button', { name: 'Add card' }))
    expect(within(newCard()).getByRole('alert').textContent).toBe('Card name is required')
    press(discard()!)
    expect(within(newCard()).queryByRole('alert')).toBeNull()

    type('card-name', 'Harbor Cash')
    fireEvent.click(within(newCard()).getByRole('button', { name: 'Add card' }))
    expect((await within(newCard()).findByRole('alert')).textContent).toBe('A card by that name exists')
    press(discard()!)
    expect(within(newCard()).queryByRole('alert')).toBeNull()
    expect(box('card-name').value).toBe('')
    expect(document.activeElement).toBe(box('card-name'))
  })

  it('never shows during an edit', () => {
    renderCards([MERIDIAN])
    fireEvent.click(screen.getByRole('button', { name: 'Edit Meridian Rewards' }))
    const dialog = screen.getByRole('dialog')
    type('card-name', 'Meridian Rewards Plus')
    expect(within(dialog).queryByRole('button', { name: /Discard draft/ })).toBeNull()
    expect(updateCreditCard).not.toHaveBeenCalled()
  })
})

describe('CategoriesPanel — Discard draft', () => {
  function renderCategories(categories: RewardCategoryOut[] = []) {
    return render(
      <ToastProvider>
        <DetailPanelProvider>
          <CategoriesPanel
            categories={categories}
            cards={[MERIDIAN]}
            spendingCategories={[]}
            suggested={new Map()}
            enteredMonths={new Map()}
            onChanged={vi.fn()}
          />
        </DetailPanelProvider>
      </ToastProvider>,
    )
  }

  const slot = () => screen.getByRole('button', { name: /^\+ New category/ })
  const newCategory = () => screen.getByRole('dialog', { name: 'New category' })
  const discard = () => within(newCategory()).queryByRole('button', { name: 'Discard draft — new category' })
  const pinSelect = () => within(newCategory()).getByLabelText('Pin to card') as HTMLSelectElement

  it('shows after Close only while the add form holds a draft', () => {
    renderCategories()
    fireEvent.click(slot())
    expect(discard()).toBeNull()

    type('reward-category-spend', '1200')
    expect(footButtons(newCategory())).toEqual(['Add category', 'Close', 'Discard draft — new category'])
    type('reward-category-spend', '')
    expect(discard()).toBeNull()
  })

  it('empties the form, keeps the dialog open and puts the caret in Category name', () => {
    renderCategories()
    fireEvent.click(slot())
    const dialog = newCategory()
    type('reward-category-name', 'Streaming')
    type('reward-category-spend', '360')
    fireEvent.change(pinSelect(), { target: { value: String(MERIDIAN.id) } })
    expect(slot().textContent).toBe('+ New category · draft kept')

    press(discard()!)

    expect(box('reward-category-name').value).toBe('')
    expect(box('reward-category-spend').value).toBe('')
    expect(pinSelect().value).toBe('')
    expect(newCategory()).toBe(dialog)
    expect(document.activeElement).toBe(box('reward-category-name'))
    expect(discard()).toBeNull()
    expect(slot().textContent).toBe('+ New category')
    expect(createRewardCategory).not.toHaveBeenCalled()
  })

  it("clears the form's refusal and its save's", async () => {
    vi.mocked(createRewardCategory).mockRejectedValue(new ApiError('A category by that name exists', 409))
    renderCategories()
    fireEvent.click(slot())
    type('reward-category-spend', '360')
    fireEvent.click(within(newCategory()).getByRole('button', { name: 'Add category' }))
    expect(within(newCategory()).getByRole('alert').textContent).toBe('Category name is required')
    press(discard()!)
    expect(within(newCategory()).queryByRole('alert')).toBeNull()

    type('reward-category-name', 'Streaming')
    fireEvent.click(within(newCategory()).getByRole('button', { name: 'Add category' }))
    expect((await within(newCategory()).findByRole('alert')).textContent).toBe('A category by that name exists')
    press(discard()!)
    expect(within(newCategory()).queryByRole('alert')).toBeNull()
    expect(document.activeElement).toBe(box('reward-category-name'))
  })

  it('never shows during an edit', () => {
    renderCategories([TRAVEL])
    fireEvent.click(screen.getByRole('button', { name: 'Edit Travel' }))
    const dialog = screen.getByRole('dialog')
    type('reward-category-name', 'Travel and transit')
    expect(within(dialog).queryByRole('button', { name: /Discard draft/ })).toBeNull()
    expect(updateRewardCategory).not.toHaveBeenCalled()
  })
})
