import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import type { AccountOut, CategoryOut, PersonOut } from '../../types/api'
import ToastProvider from '../ToastProvider'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { installRealisticFocus } from '../../testing/realisticFocus'
import AccountsCard from './AccountsCard'
import CategoriesCard from './CategoriesCard'
import HouseholdCard from './HouseholdCard'

vi.mock('../../api/netWorth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/netWorth')>()),
  fetchAccounts: vi.fn(),
  createAccount: vi.fn(),
  updateAccount: vi.fn(),
  updateAccountLogged: vi.fn(),
  deleteAccount: vi.fn(),
  reorderAccounts: vi.fn(),
}))
import { createAccount, fetchAccounts, updateAccount } from '../../api/netWorth'
vi.mock('../../api/spending', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/spending')>()),
  fetchCategories: vi.fn(),
  createCategory: vi.fn(),
  updateCategory: vi.fn(),
  updateCategoryLogged: vi.fn(),
  deleteCategory: vi.fn(),
  reorderCategories: vi.fn(),
}))
import { createCategory, fetchCategories, updateCategory } from '../../api/spending'
vi.mock('../../api/household', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/household')>()),
  fetchHousehold: vi.fn(),
  createPerson: vi.fn(),
  updatePerson: vi.fn(),
  putMarriageDate: vi.fn(),
}))
import { createPerson, fetchHousehold } from '../../api/household'
vi.mock('../../api/lifecycle', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/lifecycle')>()),
  undoBatch: vi.fn(),
}))

// "Discard draft" in the Settings page's three add forms (2026-12-09 dialog polish spec §5). Invented
// people, accounts and categories only: the repository is public.

const ROBIN: PersonOut = { id: 1, name: 'Robin', is_primary: true }
const SAVINGS: AccountOut = {
  id: 30, name: 'Harbor Savings', slug: 'harbor-savings', group: 'cash', sort_order: 1, is_active: true,
  is_component: false, parent_account_id: null, person_id: 1,
}
const GARDEN: CategoryOut = { id: 50, name: 'Garden', slug: 'garden', sort_order: 1, is_active: true, kind: 'living' }

// Browser focus rules (2026-12-09 dialog surfaces, review decision I7): a parked form, or the page under a
// dialog, refuses the caret here as it does in a browser.
let restoreFocus: () => void = () => {}
beforeEach(() => {
  restoreFocus = installRealisticFocus()
  vi.mocked(fetchAccounts).mockResolvedValue([SAVINGS])
  vi.mocked(fetchCategories).mockResolvedValue([GARDEN])
  vi.mocked(fetchHousehold).mockResolvedValue({ people: [ROBIN], marriage_date: null })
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
const footButtons = (dialog: HTMLElement) =>
  [...dialog.querySelector('.form-inset-foot')!.querySelectorAll('button')].map((b) => b.textContent)

describe('AccountsCard — Discard draft', () => {
  function renderAccounts() {
    return render(
      <ToastProvider>
        <DetailPanelProvider>
          <AccountsCard people={[ROBIN]} />
        </DetailPanelProvider>
      </ToastProvider>,
    )
  }

  const slot = () => screen.getByRole('button', { name: /^\+ New account/ })
  const newAccount = () => screen.getByRole('dialog', { name: 'New account' })
  const discard = () => within(newAccount()).queryByRole('button', { name: 'Discard draft — new account' })
  const nameBox = () => within(newAccount()).getByLabelText('Account name') as HTMLInputElement
  const groupBox = () => within(newAccount()).getByLabelText('Group') as HTMLSelectElement

  it('shows after Close only with a draft; a press empties the form, keeps the dialog and puts the caret in Account name', async () => {
    renderAccounts()
    await screen.findByRole('button', { name: 'Edit Harbor Savings' })
    fireEvent.click(slot())
    expect(discard()).toBeNull()

    fireEvent.change(nameBox(), { target: { value: 'Rainy-day fund' } })
    fireEvent.change(groupBox(), { target: { value: 'taxable' } })
    const dialog = newAccount()
    expect(footButtons(dialog)).toEqual(['Add account', 'Close', 'Discard draft — new account'])
    expect(slot().textContent).toBe('+ New account · draft kept')

    press(discard()!)

    expect(nameBox().value).toBe('')
    expect(groupBox().value).toBe('cash')
    expect(newAccount()).toBe(dialog)
    expect(document.activeElement).toBe(nameBox())
    expect(discard()).toBeNull()
    expect(slot().textContent).toBe('+ New account')
    expect(createAccount).not.toHaveBeenCalled()
  })

  it("clears the form's refusal and its save's", async () => {
    vi.mocked(createAccount).mockRejectedValue(new ApiError("account 'rainy-day-fund' already exists", 409))
    renderAccounts()
    await screen.findByRole('button', { name: 'Edit Harbor Savings' })
    fireEvent.click(slot())
    fireEvent.change(groupBox(), { target: { value: 'taxable' } })
    fireEvent.click(within(newAccount()).getByRole('button', { name: 'Add account' }))
    expect(within(newAccount()).getByRole('alert').textContent).toBe('Account name is required.')
    press(discard()!)
    expect(within(newAccount()).queryByRole('alert')).toBeNull()

    fireEvent.change(nameBox(), { target: { value: 'Rainy-day fund' } })
    fireEvent.click(within(newAccount()).getByRole('button', { name: 'Add account' }))
    expect((await within(newAccount()).findByRole('alert')).textContent).toBe("account 'rainy-day-fund' already exists")
    press(discard()!)
    expect(within(newAccount()).queryByRole('alert')).toBeNull()
    expect(document.activeElement).toBe(nameBox())
  })

  it('holds a caret left on it, quiet, while the add lands and the list reloads: never on <body>', async () => {
    const RAINY: AccountOut = { ...SAVINGS, id: 31, name: 'Rainy-day fund', slug: 'rainy-day-fund', sort_order: 2 }
    vi.mocked(createAccount).mockResolvedValue(RAINY)
    renderAccounts()
    await screen.findByRole('button', { name: 'Edit Harbor Savings' })
    let reload!: () => void
    vi.mocked(fetchAccounts).mockReturnValueOnce(new Promise((resolve) => { reload = () => resolve([SAVINGS, RAINY]) }))
    fireEvent.click(slot())
    fireEvent.change(nameBox(), { target: { value: 'Rainy-day fund' } })
    press(within(newAccount()).getByRole('button', { name: 'Add account' }))
    // Pressed while the add runs: swallowed, the caret on it.
    const button = discard()!
    press(button)
    // The add lands and empties the form; the reload has not answered yet.
    await act(async () => {})
    expect(nameBox().value).toBe('')
    expect(discard()).toBe(button)
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(button)
    // The reload answers: the add's save is done, the dialog closes, and the caret lands on the new row.
    await act(async () => { reload() })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Rainy-day fund' }))
  })

  it('never shows during an edit', async () => {
    renderAccounts()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Harbor Savings' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit account' })
    fireEvent.change(within(dialog).getByLabelText('Account name'), { target: { value: 'Harbor High-Yield' } })
    expect(within(dialog).queryByRole('button', { name: /Discard draft/ })).toBeNull()
    expect(updateAccount).not.toHaveBeenCalled()
  })
})

describe('CategoriesCard — Discard draft', () => {
  function renderCategories() {
    return render(
      <ToastProvider>
        <DetailPanelProvider>
          <CategoriesCard />
        </DetailPanelProvider>
      </ToastProvider>,
    )
  }

  const slot = () => screen.getByRole('button', { name: /^\+ New category/ })
  const newCategory = () => screen.getByRole('dialog', { name: 'New category' })
  const discard = () => within(newCategory()).queryByRole('button', { name: 'Discard draft — new category' })
  const nameBox = () => within(newCategory()).getByLabelText('Category name') as HTMLInputElement

  it('shows after Close only with a draft; a press empties the form, keeps the dialog and puts the caret in Category name', async () => {
    renderCategories()
    await screen.findByText('Garden')
    fireEvent.click(slot())
    expect(discard()).toBeNull()

    fireEvent.change(nameBox(), { target: { value: 'Bicycle upkeep' } })
    const dialog = newCategory()
    expect(footButtons(dialog)).toEqual(['Add category', 'Close', 'Discard draft — new category'])

    press(discard()!)

    expect(nameBox().value).toBe('')
    expect(newCategory()).toBe(dialog)
    expect(document.activeElement).toBe(nameBox())
    expect(discard()).toBeNull()
    expect(slot().textContent).toBe('+ New category')
    expect(createCategory).not.toHaveBeenCalled()
  })

  it("clears the save's refusal", async () => {
    vi.mocked(createCategory).mockRejectedValue(new ApiError("category 'bicycle-upkeep' already exists", 409))
    renderCategories()
    await screen.findByText('Garden')
    fireEvent.click(slot())
    fireEvent.change(nameBox(), { target: { value: 'Bicycle upkeep' } })
    fireEvent.click(within(newCategory()).getByRole('button', { name: 'Add category' }))
    expect((await within(newCategory()).findByRole('alert')).textContent).toBe("category 'bicycle-upkeep' already exists")
    press(discard()!)
    expect(within(newCategory()).queryByRole('alert')).toBeNull()
    expect(nameBox().value).toBe('')
    expect(document.activeElement).toBe(nameBox())
  })

  it('never shows during an edit', async () => {
    renderCategories()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Garden' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit category' })
    fireEvent.change(within(dialog).getByLabelText('Category name'), { target: { value: 'Garden and yard' } })
    expect(within(dialog).queryByRole('button', { name: /Discard draft/ })).toBeNull()
    expect(updateCategory).not.toHaveBeenCalled()
  })
})

describe('HouseholdCard — Discard draft', () => {
  function renderHousehold() {
    return render(
      <DetailPanelProvider>
        <HouseholdCard onPeopleChange={vi.fn()} />
      </DetailPanelProvider>,
    )
  }

  const slot = () => screen.getByRole('button', { name: /^\+ New member/ })
  const newMember = () => screen.getByRole('dialog', { name: 'New member' })
  const discard = () => within(newMember()).queryByRole('button', { name: 'Discard draft — new member' })
  const nameBox = () => within(newMember()).getByLabelText('Add a household member') as HTMLInputElement

  it('shows after Close only with a draft; a press empties the box, keeps the dialog and puts the caret in it', async () => {
    renderHousehold()
    await screen.findByText('Robin')
    fireEvent.click(slot())
    expect(discard()).toBeNull()

    // Spaces alone are no draft, as the slot says.
    fireEvent.change(nameBox(), { target: { value: '   ' } })
    expect(discard()).toBeNull()
    fireEvent.change(nameBox(), { target: { value: 'Avery' } })
    const dialog = newMember()
    expect(footButtons(dialog)).toEqual(['Add member', 'Close', 'Discard draft — new member'])
    expect(slot().textContent).toBe('+ New member · draft kept')

    press(discard()!)

    expect(nameBox().value).toBe('')
    expect(newMember()).toBe(dialog)
    expect(document.activeElement).toBe(nameBox())
    expect(discard()).toBeNull()
    expect(slot().textContent).toBe('+ New member')
    expect(createPerson).not.toHaveBeenCalled()
  })

  it("clears the save's refusal", async () => {
    vi.mocked(createPerson).mockRejectedValue(new ApiError("person 'Avery' already exists", 409))
    renderHousehold()
    await screen.findByText('Robin')
    fireEvent.click(slot())
    fireEvent.change(nameBox(), { target: { value: 'Avery' } })
    fireEvent.click(within(newMember()).getByRole('button', { name: 'Add member' }))
    expect((await within(newMember()).findByRole('alert')).textContent).toBe("person 'Avery' already exists")
    press(discard()!)
    expect(within(newMember()).queryByRole('alert')).toBeNull()
    expect(nameBox().value).toBe('')
    expect(document.activeElement).toBe(nameBox())
  })

  it('holds a caret left on it, quiet, while the add lands and the household reloads: never on <body>', async () => {
    const AVERY: PersonOut = { id: 2, name: 'Avery', is_primary: false }
    vi.mocked(createPerson).mockResolvedValue(AVERY)
    renderHousehold()
    await screen.findByText('Robin')
    let reload!: () => void
    vi.mocked(fetchHousehold).mockReturnValueOnce(new Promise((resolve) => {
      reload = () => resolve({ people: [ROBIN, AVERY], marriage_date: null })
    }))
    fireEvent.click(slot())
    fireEvent.change(nameBox(), { target: { value: 'Avery' } })
    press(within(newMember()).getByRole('button', { name: 'Add member' }))
    // Pressed while the add runs: swallowed, the caret on it.
    const button = discard()!
    press(button)
    // The add lands and empties the box; the reload has not answered yet.
    await act(async () => {})
    expect(nameBox().value).toBe('')
    expect(discard()).toBe(button)
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(button)
    // The reload answers: the add's save is done, the dialog closes, the caret back on the slot.
    await act(async () => { reload() })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(slot())
  })
})
