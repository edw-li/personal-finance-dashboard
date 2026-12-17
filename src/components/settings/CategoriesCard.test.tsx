import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import type { ActivityBatch, CategoryOut } from '../../types/api'
import { REORDER_INSTRUCTIONS } from '../reorder/reorderMath'
import ToastProvider from '../ToastProvider'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { ConfirmProvider } from '../feedback/confirm'
import CategoriesCardOnPage from './CategoriesCard'
import { expectInDocumentOrder } from '../../testing/domOrder'
import { installRealisticFocus } from '../../testing/realisticFocus'

/** The card as the app renders it: inside the detail panel provider (App.tsx), whose dialog layer
 *  holds its form (2026-12-09 dialog surfaces spec #7), under the confirm provider that asks before an
 *  unsaved edit is put away (2026-12-09 dialog polish D35). Toasts stand outside it, as in the app. */
function CategoriesCard() {
  return <ConfirmProvider><DetailPanelProvider><CategoriesCardOnPage /></DetailPanelProvider></ConfirmProvider>
}

vi.mock('../../api/spending', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/spending')>()),
  fetchCategories: vi.fn(),
  createCategory: vi.fn(),
  updateCategory: vi.fn(),
  updateCategoryLogged: vi.fn(),
  deleteCategory: vi.fn(),
  reorderCategories: vi.fn(),
}))
import {
  createCategory,
  deleteCategory,
  fetchCategories,
  reorderCategories,
  updateCategory,
  updateCategoryLogged,
} from '../../api/spending'
vi.mock('../../api/lifecycle', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/lifecycle')>()),
  undoBatch: vi.fn(),
}))
import { undoBatch } from '../../api/lifecycle'

const GROCERIES: CategoryOut = {
  id: 5,
  name: 'Groceries',
  slug: 'groceries',
  sort_order: 1,
  is_active: true,
  kind: 'living',
}
const PETS: CategoryOut = {
  id: 6,
  name: 'Pets',
  slug: 'pets',
  sort_order: 2,
  is_active: false,
  kind: 'living',
}
// The real category that started this program: $5,044.00 in April 2026, counted as living
// spend until the kind existed (spec §0).
const TAXES: CategoryOut = {
  id: 7,
  name: 'Taxes',
  slug: 'taxes',
  sort_order: 3,
  is_active: true,
  kind: 'tax',
}
// Added in another tab while this one still showed three rows (the 409 case, spec §9).
const WEDDING: CategoryOut = {
  id: 8,
  name: 'Wedding',
  slug: 'wedding',
  sort_order: 4,
  is_active: true,
  kind: 'living',
}
// The change log's answer to an Undo (POST /activity/batches/{id}/undo).
const UNDONE: ActivityBatch = {
  type: 'batch',
  batch_id: 'undo-1',
  at: '2026-09-23T12:00:00Z',
  source: 'undo',
  actor: 'admin@example.com',
  label: 'Undid: Moved category Pets',
  month: null,
  rows: 3,
  undoable: true,
  undone_by: null,
}
// R1's stale-list sentence for this route (2026-09-23 reorder spec §8.3).
const STALE = 'The spending categories changed since this list was loaded — nothing was moved.'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

// Browser focus rules (dialog surfaces spec §10.1, I7): the page under a dialog and a parked form refuse
// the caret, so every focus assertion below is one a browser would make too.
let restoreFocus: () => void = () => {}

beforeEach(() => {
  restoreFocus = installRealisticFocus()
  vi.mocked(fetchCategories).mockResolvedValue([GROCERIES, PETS, TAXES])
  vi.mocked(createCategory).mockResolvedValue(GROCERIES)
  vi.mocked(updateCategory).mockResolvedValue(GROCERIES)
  vi.mocked(updateCategoryLogged).mockResolvedValue({ data: GROCERIES, batchId: 'kind-batch' })
  vi.mocked(deleteCategory).mockResolvedValue({ batchId: null })
  vi.mocked(reorderCategories).mockResolvedValue({ data: [PETS, GROCERIES, TAXES], batchId: 'batch-7' })
  vi.mocked(undoBatch).mockResolvedValue(UNDONE)
  // jsdom has no layout: a keyboard lift measures every row at y=0 and asks the page to scroll it
  // clear of the top edge zone, and jsdom does not implement window.scrollBy.
  window.scrollBy = vi.fn()
})

afterEach(() => {
  cleanup()
  restoreFocus()
  // Reset, not clear: a test that fails before consuming its mockReturnValueOnce answers would
  // leave them queued for the next test. beforeEach re-seeds every mock in this file.
  vi.resetAllMocks()
})

const grip = (name: string) => screen.getByRole('button', { name: `Reorder ${name}` })
/** The keyboard reorder (spec §2.4): each key pressed on the row's grip, in order. */
function press(name: string, ...keys: string[]) {
  for (const key of keys) fireEvent.keyDown(grip(name), { key })
}
/** The table's rows by id, top to bottom — the order on screen. */
const rowIds = () =>
  [...document.querySelectorAll('.category-table tbody tr')].map((row) =>
    row.getAttribute('data-reorder-id'),
  )
const row = (id: number) =>
  document.querySelector(`.category-table tbody tr[data-reorder-id="${id}"]`)
/** The card's reorder live region (the toast layer's alert region is a <div>). */
const live = () => document.querySelector('span[aria-live="assertive"]')?.textContent ?? ''
/** The add/edit form, found through its one box: a label query reaches a parked form too. */
const nameBox = () => screen.getByLabelText('Category name') as HTMLInputElement
const categoryForm = () => nameBox().closest('form') as HTMLFormElement
/** The "+ New category" slot. "· draft kept" may trail its name; it never hides (dialog surfaces spec §3.3). */
const slot = () => screen.getByRole('button', { name: /^\+ New category/ })
const dialogOf = (name: string) => screen.getByRole('dialog', { name })
const noDialog = () => expect(screen.queryByRole('dialog')).toBeNull()
/** Closed, the form waits in the dialog layer's hidden holder — in the document, never unmounted. Keyed
 *  on what Dialog documents for a keepMounted host (connected, under a `[hidden]` element), not on the
 *  provider's own class names. */
const parked = (element: Element) => element.isConnected && element.closest('[hidden]') !== null
const subtitleOf = (dialog: HTMLElement) => dialog.querySelector('.dialog-subtitle')?.textContent
/** Opens the add dialog the way a reader does, and proves it opened: a label query would find the box
 *  in a parked form too. */
function openForm() {
  fireEvent.click(slot())
  expect(dialogOf('New category').contains(categoryForm())).toBe(true)
  expect(categoryForm().hidden).toBe(false)
}

it('opens an Edit in its dialog with the caret in the name, and returns Escape to its row (dialog surfaces spec #7)', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')
  const edit = screen.getByRole('button', { name: 'Edit Groceries' })
  expect(edit.getAttribute('aria-haspopup')).toBe('dialog')
  fireEvent.click(edit)
  const dialog = dialogOf('Edit category')
  const input = screen.getByLabelText('Category name') as HTMLInputElement
  expect(dialog.contains(input)).toBe(true)
  expect(document.activeElement).toBe(input)
  expect(input.selectionEnd).toBe(input.value.length)
  // The row under edit stays marked in the list under the dialog.
  expect(row(5)?.getAttribute('aria-current')).toBe('true')
  fireEvent.keyDown(input, { key: 'Escape' })
  noDialog()
  expect(document.activeElement).toBe(edit)
  expect(row(5)?.hasAttribute('aria-current')).toBe(false)
})

it('changes kind optimistically and locks only the row, then undoes the logged batch', async () => {
  const patch = deferred<{ data: CategoryOut; batchId: string }>()
  vi.mocked(updateCategoryLogged).mockReturnValue(patch.promise)
  render(<ToastProvider><CategoriesCard /></ToastProvider>)
  await screen.findByRole('table')
  const kinds = within(screen.getByRole('group', { name: 'Kind for Groceries' }))
  fireEvent.click(kinds.getByRole('button', { name: 'Transfer' }))
  expect(kinds.getByRole('button', { name: 'Transfer' }).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('button', { name: 'Edit Pets' }).getAttribute('aria-disabled')).not.toBe('true')
  await act(async () => patch.resolve({ data: { ...GROCERIES, kind: 'transfer' }, batchId: 'kind-batch' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
  await waitFor(() => expect(undoBatch).toHaveBeenCalledWith('kind-batch'))
  await waitFor(() => expect(kinds.getByRole('button', { name: 'Living' }).getAttribute('aria-pressed')).toBe('true'))
})

it('deletes before offering Undo and restores the identical category with focus', async () => {
  vi.mocked(deleteCategory).mockResolvedValue({ batchId: 'delete-batch' })
  render(<ToastProvider><CategoriesCard /></ToastProvider>)
  await screen.findByRole('table')
  vi.mocked(fetchCategories).mockResolvedValue([PETS, TAXES])
  const remove = screen.getByRole('button', { name: 'Delete Groceries' })
  remove.focus()
  fireEvent.click(remove)
  const undo = await screen.findByRole('button', { name: 'Undo' })
  expect(row(5)).toBeNull()
  // The caret the deleted row took with it lands on its neighbour's kebab: Delete sits in the row's
  // menu, which a browser cannot focus while it is closed (2026-12-16 secondary tabs UX spec §3.2).
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions for Pets' }))
  vi.mocked(fetchCategories).mockResolvedValue([GROCERIES, PETS, TAXES])
  fireEvent.click(undo)
  await waitFor(() => expect(row(5)?.hasAttribute('data-flash')).toBe(true))
  // …and an Undo puts it on the restored row's kebab (spec §3.2).
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions for Groceries' }))
})

it('lists the categories with their retirement state', async () => {
  render(<CategoriesCard />)
  const table = within(await screen.findByRole('table'))

  expect(table.getByText('Groceries')).toBeTruthy()
  expect(table.getByText('Pets')).toBeTruthy()
  expect(table.getByText('Retired')).toBeTruthy()
})

// Quiet rows (2026-12-16 secondary tabs UX spec §3.1, §3.4): the status pill speaks only for the exception.
it('prints only the Retired pill, and draws the Status column only while a listed category is retired', async () => {
  vi.mocked(fetchCategories).mockResolvedValue([GROCERIES, TAXES])
  render(<ToastProvider><CategoriesCard /></ToastProvider>)
  const table = await screen.findByRole('table')
  const headers = () => [...table.querySelectorAll('thead th')].map((th) => th.textContent)
  expect(headers()).toEqual(['', 'Category', 'Kind', ''])
  expect(within(table).queryByText('Active')).toBeNull()
  expect(row(5)?.children).toHaveLength(4)

  // Retiring one brings the column back at once, the pill on that row alone.
  vi.mocked(updateCategoryLogged).mockResolvedValue({ data: { ...GROCERIES, is_active: false }, batchId: 'retire-batch' })
  vi.mocked(fetchCategories).mockResolvedValue([{ ...GROCERIES, is_active: false }, TAXES])
  fireEvent.click(screen.getByRole('button', { name: 'Retire Groceries' }))
  await waitFor(() => expect(headers()).toEqual(['', 'Category', 'Kind', 'Status', '']))
  expect(row(5)?.children[3]?.textContent).toBe('Retired')
  expect(row(7)?.children[3]?.textContent).toBe('')
  expect(within(table).queryByText('Active')).toBeNull()
})

it('arranges each row as Edit, then Retire / Restore and Delete in the row’s menu, Delete last (spec §3.4)', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')
  const menu = screen.getByRole('group', { name: 'More actions for Pets' })
  expect([...menu.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'))).toEqual([
    'Restore Pets',
    'Delete Pets',
  ])
  const more = screen.getByRole('button', { name: 'More actions for Pets' })
  expect(more.getAttribute('popovertarget')).toBe(menu.id)
  expect(screen.getByRole('button', { name: 'Edit Pets' }).nextElementSibling).toBe(more)
})

it('shuts the kebab while the row is locked, and spins it while its Retire is in flight (spec §3.2)', async () => {
  const patch = deferred<{ data: CategoryOut; batchId: string }>()
  vi.mocked(updateCategoryLogged).mockReturnValue(patch.promise)
  render(<ToastProvider><CategoriesCard /></ToastProvider>)
  await screen.findByRole('table')
  const more = () => screen.getByRole('button', { name: 'More actions for Groceries' })
  expect(more().getAttribute('aria-disabled')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Retire Groceries' }))
  // The caret stays on the kebab the menu closed onto, and the kebab says the work is running.
  expect(document.activeElement).toBe(more())
  expect(more().getAttribute('aria-busy')).toBe('true')
  expect(more().getAttribute('aria-disabled')).toBe('true')
  await act(async () => patch.resolve({ data: { ...GROCERIES, is_active: false }, batchId: 'retire-batch' }))
  await waitFor(() => expect(more().getAttribute('aria-busy')).toBeNull())

  // A kind change locks the row too, but it is no menu action: the kebab goes quiet without spinning.
  const kind = deferred<{ data: CategoryOut; batchId: string }>()
  vi.mocked(updateCategoryLogged).mockReturnValue(kind.promise)
  fireEvent.click(within(screen.getByRole('group', { name: 'Kind for Taxes' })).getByRole('button', { name: 'Living' }))
  const taxesMore = screen.getByRole('button', { name: 'More actions for Taxes' })
  expect(taxesMore.getAttribute('aria-disabled')).toBe('true')
  expect(taxesMore.getAttribute('aria-busy')).toBeNull()
  await act(async () => kind.resolve({ data: { ...TAXES, kind: 'living' }, batchId: 'kind-batch' }))
})

it('creates a category from its name alone — it lands at the end of the list (reorder spec §3.3)', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')
  openForm()

  fireEvent.change(screen.getByLabelText('Category name'), { target: { value: '  Wedding  ' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add category' }))

  await waitFor(() => expect(vi.mocked(createCategory)).toHaveBeenCalledTimes(1))
  // No sort_order key at all: the server appends a create that names no position.
  expect(vi.mocked(createCategory).mock.calls[0][0]).toStrictEqual({ name: 'Wedding' })
  await waitFor(() => expect(vi.mocked(fetchCategories)).toHaveBeenCalledTimes(2))
})

it('offers no Sort order box: the order is the table’s (reorder spec §4.1)', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')

  expect(screen.queryByLabelText('Sort order')).toBeNull()
})

it('renames through the edit dialog', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')

  fireEvent.click(screen.getByRole('button', { name: 'Edit Groceries' }))
  expect((screen.getByLabelText('Category name') as HTMLInputElement).value).toBe('Groceries')
  fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Food' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save category' }))

  await waitFor(() => expect(vi.mocked(updateCategory)).toHaveBeenCalledTimes(1))
  // The name alone: sending the stored position back would undo a drag made since this render.
  expect(vi.mocked(updateCategory).mock.calls[0]).toStrictEqual([5, { name: 'Food' }])
})

it('retires and restores without touching the other columns', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')

  fireEvent.click(screen.getByRole('button', { name: 'Retire Groceries' }))
  await waitFor(() =>
    expect(vi.mocked(updateCategoryLogged)).toHaveBeenCalledWith(5, { is_active: false }),
  )

  // The card stays busy until the Retire's reload has landed (a write holds the row buttons with
  // the grips): the second click waits for it rather than racing it.
  const restore = () => screen.getByRole('button', { name: 'Restore Pets' }) as HTMLButtonElement
  await waitFor(() => expect(restore().disabled).toBe(false))
  fireEvent.click(restore())
  await waitFor(() =>
    expect(vi.mocked(updateCategoryLogged)).toHaveBeenCalledWith(6, { is_active: true }),
  )
})

it('surfaces the delete 409 as a toast and keeps the row', async () => {
  vi.mocked(deleteCategory).mockRejectedValue(
    new ApiError('category has 31 monthly rows — deactivate it instead', 409),
  )
  render(
    <ToastProvider>
      <CategoriesCard />
    </ToastProvider>,
  )
  await screen.findByRole('table')

  fireEvent.click(screen.getByRole('button', { name: 'Delete Groceries' }))

  const toast = await screen.findByText('category has 31 monthly rows — deactivate it instead')
  expect(toast.className).toBe('toast-message')
  expect(within(screen.getByRole('table')).getByText('Groceries')).toBeTruthy()
  expect(vi.mocked(fetchCategories)).toHaveBeenCalledTimes(1)
})

it('banners a failed load and refetches on Retry', async () => {
  vi.mocked(fetchCategories)
    .mockRejectedValueOnce(new ApiError('categories unavailable', 503))
    .mockResolvedValue([GROCERIES])
  render(<CategoriesCard />)

  expect(
    await screen.findByText("Couldn't load the categories — the server had a problem (HTTP 503)"),
  ).toBeTruthy()
  expect(screen.queryByRole('table')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Retry loading the categories' }))
  expect(await screen.findByRole('table')).toBeTruthy()
  expect(vi.mocked(fetchCategories)).toHaveBeenCalledTimes(2)
})

it('shows each category kind on a three-way picker', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')

  const groceries = within(screen.getByRole('group', { name: 'Kind for Groceries' }))
  expect(groceries.getByRole('button', { name: 'Living' }).getAttribute('aria-pressed')).toBe(
    'true',
  )
  expect(groceries.getByRole('button', { name: 'Tax' }).getAttribute('aria-pressed')).toBe('false')
  expect(groceries.getByRole('button', { name: 'Transfer' }).getAttribute('aria-pressed')).toBe(
    'false',
  )
  // The picker READS the row, it does not hold its own copy: Taxes must land on Tax.
  const taxes = within(screen.getByRole('group', { name: 'Kind for Taxes' }))
  expect(taxes.getByRole('button', { name: 'Tax' }).getAttribute('aria-pressed')).toBe('true')
  expect(taxes.getByRole('button', { name: 'Living' }).getAttribute('aria-pressed')).toBe('false')
})

it('PATCHes the kind alone and re-reads the list', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')

  fireEvent.click(
    within(screen.getByRole('group', { name: 'Kind for Groceries' })).getByRole('button', {
      name: 'Transfer',
    }),
  )

  await waitFor(() => expect(vi.mocked(updateCategoryLogged)).toHaveBeenCalledTimes(1))
  // ONLY kind on the wire — toggleActive's rule: sending the name and position back would
  // let a stale render overwrite a concurrent edit.
  expect(vi.mocked(updateCategoryLogged).mock.calls[0]).toEqual([5, { kind: 'transfer' }])
  await waitFor(() => expect(vi.mocked(fetchCategories)).toHaveBeenCalledTimes(2))
})

it('does not PATCH when the kind a row already has is clicked again', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')

  fireEvent.click(
    within(screen.getByRole('group', { name: 'Kind for Taxes' })).getByRole('button', {
      name: 'Tax',
    }),
  )

  // Segmented reports every click, including one on the active button. A PATCH that changes
  // nothing would still write a change-log batch offering to "undo" a no-op.
  await waitFor(() => expect(vi.mocked(fetchCategories)).toHaveBeenCalledTimes(1))
  expect(vi.mocked(updateCategoryLogged)).not.toHaveBeenCalled()
})

it('spells out what each kind means and that a change moves ALL history — on each kind button and in the card’s ⓘ (manage tabs spec §1.5)', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')

  // The rules line says the one thing to know before choosing a kind…
  expect(screen.getByText(/Changing a kind recomputes all history\.$/).className).toBe('drill-hint form-rules')
  // …each kind button carries its own definition, read while deciding that row's picker — bare: a
  // screen reader says the button's name before its title, so the title does not say it again…
  const kinds = within(screen.getByRole('group', { name: 'Kind for Groceries' }))
  expect(kinds.getByRole('button', { name: 'Living' }).title).toBe(
    'money that left the household — food, housing, a loan payment you must fund each month.',
  )
  expect(kinds.getByRole('button', { name: 'Tax' }).title).toBe(
    'an income-tax payment made from take-home — the April bill, estimated payments; payroll withholding is not here, it never reaches net pay.',
  )
  expect(kinds.getByRole('button', { name: 'Transfer' }).title).toBe(
    'money that stayed yours — a brokerage or savings deposit, extra principal — part of net worth, not spend.',
  )
  // …and the card's ⓘ reads all three, each under its kind's name as before, with the whole kind
  // sentence, word for word.
  fireEvent.click(screen.getByRole('button', { name: /^About The spending matrix's/ }))
  const hint = screen.getByRole('tooltip').textContent
  expect(hint).toContain('Living: money that left the household — food, housing, a loan payment you must fund each month.')
  expect(hint).toContain('Tax: an income-tax payment made from take-home — the April bill, estimated payments; payroll withholding is not here, it never reaches net pay.')
  expect(hint).toContain('Transfer: money that stayed yours — a brokerage or savings deposit, extra principal — part of net worth, not spend.')
  expect(hint).toContain(
    'Changing a kind recomputes ALL history: every month, chart and projection that reads it moves, not just this one. The change is recorded in Activity.',
  )
  // The bulleted notes under the table are gone: nothing is said twice in the card's body.
  expect(screen.queryByText(/^Living: money that left the household/)).toBeNull()
})

it('toasts a refused kind change and leaves the row on its old kind', async () => {
  vi.mocked(updateCategoryLogged).mockRejectedValue(
    new ApiError('kind must be one of: living, tax, transfer', 422),
  )
  render(<ToastProvider><CategoriesCard /></ToastProvider>)
  await screen.findByRole('table')

  fireEvent.click(
    within(screen.getByRole('group', { name: 'Kind for Groceries' })).getByRole('button', {
      name: 'Tax',
    }),
  )

  expect(await screen.findByText('kind must be one of: living, tax, transfer')).toBeTruthy()
  // No optimistic local copy: a refused change must leave Groceries reading Living.
  expect(
    within(screen.getByRole('group', { name: 'Kind for Groceries' }))
      .getByRole('button', { name: 'Living' })
      .getAttribute('aria-pressed'),
  ).toBe('true')
})

it('renders a validation error inline with no Retry beside it (motion spec §9)', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')
  openForm()
  fireEvent.submit(screen.getByRole('button', { name: 'Add category' }).closest('form')!)

  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe('Category name is required.')
  // In the dialog it answers, which stays open, its box given the caret.
  expect(dialogOf('New category').contains(alert)).toBe(true)
  expect(document.activeElement).toBe(screen.getByLabelText('Category name'))
  // Retry re-runs the FETCH: here it would invite a re-send of a form the client refused.
  expect(within(alert).queryByRole('button')).toBeNull()
})

it('is a span-12 card whose table scroller carries the row-actions column (2026-09-13 spec §7)', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')
  const card = document.getElementById('categories') as HTMLElement
  expect(card.classList.contains('span-12')).toBe(true)
  expect(card.querySelector('.settings-scroll')).not.toBeNull()
  expect(card.querySelectorAll('td.row-actions').length).toBeGreaterThan(0)
})

// --- drag to reorder (2026-09-23 reorder spec §4.1) ---

it('draws a grip column where the Sort column was, on a table whose cells carry their own hairlines', async () => {
  render(<CategoriesCard />)
  const table = await screen.findByRole('table')

  expect(table.classList.contains('reorder-table')).toBe(true)
  const headers = [...table.querySelectorAll('thead th')]
  expect(headers.map((th) => th.textContent)).toEqual(['', 'Category', 'Kind', 'Status', ''])
  expect(headers[0].className).toBe('reorder-grip-cell')
  expect(headers[0].getAttribute('aria-hidden')).toBe('true')
  // One grip per row, in the first cell, named for its row.
  for (const name of ['Groceries', 'Pets', 'Taxes']) {
    expect(grip(name).closest('td')?.className).toBe('reorder-grip-cell')
  }
  // The instructions every grip points at, and the live region, sit OUTSIDE the table.
  const instructions = document.getElementById(grip('Groceries').getAttribute('aria-describedby') ?? '')
  expect(instructions?.textContent).toBe(REORDER_INSTRUCTIONS)
  expect(table.contains(instructions)).toBe(false)
  const region = document.querySelector('span[aria-live="assertive"]')
  expect(region).not.toBeNull()
  expect(table.contains(region)).toBe(false)
})

it('a list with nothing to move has a disabled grip; an empty list has none (spec §9)', async () => {
  vi.mocked(fetchCategories).mockResolvedValue([GROCERIES])
  const { unmount } = render(<CategoriesCard />)
  await screen.findByRole('table')
  expect((grip('Groceries') as HTMLButtonElement).disabled).toBe(true)
  unmount()

  vi.mocked(fetchCategories).mockResolvedValue([])
  render(<CategoriesCard />)
  expect(await screen.findByText('No categories yet — add the first one below.')).toBeTruthy()
  expect(screen.queryAllByRole('button', { name: /^Reorder / })).toEqual([])
})

it('a keyboard drop draws the new order at once and saves the WHOLE order in one PUT — a retired row moves like any other', async () => {
  const save = deferred<{ data: CategoryOut[]; batchId: string | null }>()
  vi.mocked(reorderCategories).mockReturnValue(save.promise)
  render(<CategoriesCard />)
  await screen.findByRole('table')
  expect(rowIds()).toEqual(['5', '6', '7'])

  // Pets is retired: it keeps its place in the list and moves like any other row.
  press('Pets', ' ')
  expect(live()).toBe('Picked up Pets. Position 2 of 3.')
  press('Pets', 'ArrowUp', ' ')

  // Optimistic: the rows stand in the dropped order before the server answers…
  expect(rowIds()).toEqual(['6', '5', '7'])
  expect(vi.mocked(reorderCategories)).toHaveBeenCalledTimes(1)
  expect(vi.mocked(reorderCategories)).toHaveBeenCalledWith([6, 5, 7])
  // …and every grip is parked while the save is in flight: no second drop can race it.
  expect(grip('Groceries').getAttribute('aria-disabled')).toBe('true')
  expect(grip('Pets').getAttribute('aria-disabled')).toBe('true')

  // The response is the truth: whatever order it carries is the order drawn (it differs from
  // the drop here only to prove the rows were replaced, not kept).
  await act(async () => {
    save.resolve({ data: [PETS, TAXES, GROCERIES], batchId: 'batch-7' })
  })
  expect(rowIds()).toEqual(['6', '7', '5'])
  expect(grip('Groceries').getAttribute('aria-disabled')).toBeNull()
  expect(vi.mocked(fetchCategories)).toHaveBeenCalledTimes(1)
})

it('saved: the moved row flashes and a toast names it, with Undo (spec §8.1)', async () => {
  render(
    <ToastProvider>
      <CategoriesCard />
    </ToastProvider>,
  )
  await screen.findByRole('table')
  press('Pets', ' ', 'ArrowUp', ' ')

  const toast = await screen.findByText('Moved Pets')
  expect(toast.className).toBe('toast-message')
  expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
  expect(row(6)?.hasAttribute('data-reorder-saved')).toBe(true)
})

it('a save that logged nothing offers no Undo', async () => {
  vi.mocked(reorderCategories).mockResolvedValue({ data: [PETS, GROCERIES, TAXES], batchId: null })
  render(
    <ToastProvider>
      <CategoriesCard />
    </ToastProvider>,
  )
  await screen.findByRole('table')
  press('Pets', ' ', 'ArrowUp', ' ')

  expect(await screen.findByText('Moved Pets')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
})

it('Undo reverts through the change log, reloads and says so (spec §4.1)', async () => {
  render(
    <ToastProvider>
      <CategoriesCard />
    </ToastProvider>,
  )
  await screen.findByRole('table')
  press('Pets', ' ', 'ArrowUp', ' ')
  await screen.findByText('Moved Pets')
  expect(rowIds()).toEqual(['6', '5', '7'])

  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))

  await waitFor(() => expect(vi.mocked(undoBatch)).toHaveBeenCalledWith('batch-7'))
  expect(await screen.findByText('Order restored')).toBeTruthy()
  await waitFor(() => expect(rowIds()).toEqual(['5', '6', '7']))
  expect(vi.mocked(fetchCategories)).toHaveBeenCalledTimes(2)
})

it("a refused Undo shows the server's own sentence (spec §9)", async () => {
  vi.mocked(undoBatch).mockRejectedValue(
    new ApiError('Later changes touched these rows — undo those first', 409),
  )
  render(
    <ToastProvider>
      <CategoriesCard />
    </ToastProvider>,
  )
  await screen.findByRole('table')
  press('Pets', ' ', 'ArrowUp', ' ')
  await screen.findByText('Moved Pets')

  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))

  const refusal = await screen.findByText('Later changes touched these rows — undo those first')
  expect(refusal.className).toBe('toast-message')
  expect(vi.mocked(fetchCategories)).toHaveBeenCalledTimes(1)
})

// …and an Undo that fails for any other reason speaks the one §8.1 sentence every reorderable
// list shares.
it('an Undo the server could not run says why, in the shared sentence (spec §8.1)', async () => {
  vi.mocked(undoBatch).mockRejectedValue(new ApiError('Service Unavailable', 503))
  render(
    <ToastProvider>
      <CategoriesCard />
    </ToastProvider>,
  )
  await screen.findByRole('table')
  press('Pets', ' ', 'ArrowUp', ' ')
  await screen.findByText('Moved Pets')

  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))

  const failure = await screen.findByText(
    "Couldn't undo the move — the server had a problem (HTTP 503).",
  )
  expect(failure.className).toBe('toast-message')
})

it('a failed save snaps back to the last server order, says why, and reads the list again (spec §8.1)', async () => {
  vi.mocked(reorderCategories).mockRejectedValue(new ApiError('database unavailable', 503))
  render(
    <ToastProvider>
      <CategoriesCard />
    </ToastProvider>,
  )
  await screen.findByRole('table')
  press('Pets', ' ', 'ArrowUp', ' ')

  const toast = await screen.findByText(
    "Couldn't save the new order — the server had a problem (HTTP 503). The list is back to how it was.",
  )
  expect(toast.className).toBe('toast-message')
  expect(rowIds()).toEqual(['5', '6', '7'])
  // A 5xx can come AFTER the write committed, so the rows are read again: what the table shows
  // is the server's order, whichever it is — and the grips wait for it.
  await waitFor(() => expect(vi.mocked(fetchCategories)).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(grip('Pets').getAttribute('aria-disabled')).toBeNull())
  expect(rowIds()).toEqual(['5', '6', '7'])
})

it("a stale list (409) shows the server's sentence and reloads the current rows (spec §8.3)", async () => {
  vi.mocked(reorderCategories).mockRejectedValue(new ApiError(STALE, 409))
  vi.mocked(fetchCategories)
    .mockResolvedValueOnce([GROCERIES, PETS, TAXES])
    .mockResolvedValueOnce([GROCERIES, PETS, TAXES, WEDDING])
  render(
    <ToastProvider>
      <CategoriesCard />
    </ToastProvider>,
  )
  await screen.findByRole('table')
  press('Pets', ' ', 'ArrowUp', ' ')

  const toast = await screen.findByText(STALE)
  expect(toast.className).toBe('toast-message')
  await waitFor(() => expect(rowIds()).toEqual(['5', '6', '7', '8']))
  expect(vi.mocked(fetchCategories)).toHaveBeenCalledTimes(2)
})

it('a stale-list 409 that brought no sentence names its status — never an empty toast', async () => {
  vi.mocked(reorderCategories).mockRejectedValue(new ApiError('', 409))
  render(
    <ToastProvider>
      <CategoriesCard />
    </ToastProvider>,
  )
  await screen.findByRole('table')
  press('Pets', ' ', 'ArrowUp', ' ')

  const toast = await screen.findByText('HTTP 409')
  expect(toast.className).toBe('toast-message')
  await waitFor(() => expect(vi.mocked(fetchCategories)).toHaveBeenCalledTimes(2))
})

it('keeps the grips parked until the reload a write started has landed — no drop diffs against rows the write moved past', async () => {
  const reload = deferred<CategoryOut[]>()
  vi.mocked(fetchCategories)
    .mockResolvedValueOnce([GROCERIES, PETS, TAXES])
    .mockReturnValueOnce(reload.promise)
  render(<CategoriesCard />)
  await screen.findByRole('table')

  // Retire answers at once; the list it changed is still on the wire.
  fireEvent.click(screen.getByRole('button', { name: 'Retire Groceries' }))
  await waitFor(() => expect(vi.mocked(fetchCategories)).toHaveBeenCalledTimes(2))
  expect(grip('Pets').getAttribute('aria-disabled')).toBe('true')
  press('Pets', ' ', 'ArrowUp', ' ')
  expect(vi.mocked(reorderCategories)).not.toHaveBeenCalled()

  await act(async () => {
    reload.resolve([{ ...GROCERIES, is_active: false }, PETS, TAXES])
  })
  await waitFor(() => expect(grip('Pets').getAttribute('aria-disabled')).toBeNull())
  expect(within(screen.getByRole('table')).getAllByText('Retired')).toHaveLength(2)
})

it('an Undo holds the grips until the order it restored is on screen — a drop in that window sends no PUT', async () => {
  render(
    <ToastProvider>
      <CategoriesCard />
    </ToastProvider>,
  )
  await screen.findByRole('table')
  press('Pets', ' ', 'ArrowUp', ' ')
  await screen.findByText('Moved Pets')
  await waitFor(() => expect(grip('Groceries').getAttribute('aria-disabled')).toBeNull())
  const reload = deferred<CategoryOut[]>()
  vi.mocked(fetchCategories).mockReturnValueOnce(reload.promise)

  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  await screen.findByText('Order restored')

  // The undo has answered; the order it restored is still on the wire. A drop now would diff
  // against the pre-Undo rows and PUT the undone move straight back.
  expect(grip('Groceries').getAttribute('aria-disabled')).toBe('true')
  press('Groceries', ' ', 'ArrowDown', ' ')
  expect(vi.mocked(reorderCategories)).toHaveBeenCalledTimes(1)

  await act(async () => {
    reload.resolve([GROCERIES, PETS, TAXES])
  })
  await waitFor(() => expect(grip('Groceries').getAttribute('aria-disabled')).toBeNull())
  expect(rowIds()).toEqual(['5', '6', '7'])
})

it('an older toast’s Undo overlapping a later save: the grips wait for BOTH, and the overtaken save is read back, not drawn', async () => {
  render(
    <ToastProvider>
      <CategoriesCard />
    </ToastProvider>,
  )
  await screen.findByRole('table')
  // A first move, saved, with its Undo on screen.
  press('Pets', ' ', 'ArrowUp', ' ')
  await screen.findByText('Moved Pets')
  await waitFor(() => expect(grip('Taxes').getAttribute('aria-disabled')).toBeNull())
  expect(rowIds()).toEqual(['6', '5', '7'])
  // A second move, its save held on the wire…
  const save = deferred<{ data: CategoryOut[]; batchId: string | null }>()
  vi.mocked(reorderCategories).mockReturnValueOnce(save.promise)
  press('Taxes', ' ', 'ArrowUp', ' ')
  expect(rowIds()).toEqual(['6', '7', '5'])
  // …while the first move's Undo runs, and the reload after it lands.
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  await screen.findByText('Order restored')
  await waitFor(() => expect(rowIds()).toEqual(['5', '6', '7']))
  // The Undo is done, the second save is not: the grips stay parked.
  expect(grip('Groceries').getAttribute('aria-disabled')).toBe('true')

  // The save answers last. Its answer is older than the reload's (asked for before it), so it is
  // not drawn — and since it may have committed after that reload read, the list is read again.
  const reread = deferred<CategoryOut[]>()
  vi.mocked(fetchCategories).mockReturnValueOnce(reread.promise)
  await act(async () => {
    save.resolve({ data: [PETS, TAXES, GROCERIES], batchId: 'batch-8' })
  })
  expect(rowIds()).toEqual(['5', '6', '7'])
  expect(grip('Groceries').getAttribute('aria-disabled')).toBe('true')
  await act(async () => {
    reread.resolve([PETS, TAXES, GROCERIES])
  })
  await waitFor(() => expect(grip('Groceries').getAttribute('aria-disabled')).toBeNull())
  expect(rowIds()).toEqual(['6', '7', '5'])
  expect(vi.mocked(fetchCategories)).toHaveBeenCalledTimes(3)
})

it('parks the grips while the list on screen failed to reload, until a Retry brings it back', async () => {
  vi.mocked(fetchCategories)
    .mockResolvedValueOnce([GROCERIES, PETS, TAXES])
    .mockRejectedValueOnce(new ApiError('categories unavailable', 503))
    .mockResolvedValue([GROCERIES, PETS, TAXES])
  vi.mocked(reorderCategories).mockRejectedValue(new ApiError('database unavailable', 503))
  render(
    <ToastProvider>
      <CategoriesCard />
    </ToastProvider>,
  )
  await screen.findByRole('table')
  press('Pets', ' ', 'ArrowUp', ' ')

  // The save failed and so did the read after it: the rows on screen may be behind the server,
  // and a drop diffed against them would PUT an order nobody chose.
  expect(
    await screen.findByText("Couldn't load the categories — the server had a problem (HTTP 503)"),
  ).toBeTruthy()
  await waitFor(() => expect(vi.mocked(fetchCategories)).toHaveBeenCalledTimes(2))
  expect(grip('Pets').getAttribute('aria-disabled')).toBe('true')

  fireEvent.click(screen.getByRole('button', { name: 'Retry loading the categories' }))
  await waitFor(() => expect(grip('Pets').getAttribute('aria-disabled')).toBeNull())
})

it('parks every grip while another request of the card is in flight (spec §4.1 Busy)', async () => {
  const patch = deferred<{ data: CategoryOut; batchId: string | null }>()
  vi.mocked(updateCategoryLogged).mockReturnValue(patch.promise)
  render(<CategoriesCard />)
  await screen.findByRole('table')
  expect(grip('Taxes').getAttribute('aria-disabled')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Retire Groceries' }))

  expect(grip('Groceries').getAttribute('aria-disabled')).toBe('true')
  expect(grip('Taxes').getAttribute('aria-disabled')).toBe('true')
  // Parked, not disabled: the grip keeps its focus and lifts nothing.
  expect((grip('Taxes') as HTMLButtonElement).disabled).toBe(false)
  press('Taxes', ' ')
  expect(live()).toBe('')

  await act(async () => {
    patch.resolve({ data: { ...GROCERIES, is_active: false }, batchId: null })
  })
  await waitFor(() => expect(grip('Taxes').getAttribute('aria-disabled')).toBeNull())
})

it('holds every row button while a row is lifted, and gives them back when the lift is cancelled', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')
  const edit = () => screen.getByRole('button', { name: 'Edit Taxes' }) as HTMLButtonElement
  const kindTax = () =>
    within(screen.getByRole('group', { name: 'Kind for Pets' })).getByRole('button', {
      name: 'Tax',
    }) as HTMLButtonElement

  press('Groceries', ' ')
  expect(edit().getAttribute('aria-disabled')).toBe('true')
  expect(screen.getByRole('button', { name: 'Delete Pets' }).getAttribute('aria-disabled')).toBe('true')
  expect(kindTax().disabled).toBe(true)

  press('Groceries', 'Escape')
  expect(live()).toBe('Cancelled. Groceries is back at position 1 of 3.')
  expect(edit().getAttribute('aria-disabled')).toBeNull()
  expect(kindTax().disabled).toBe(false)
})

it('says what the order is for above the table, and how to change it in the card’s ⓘ (spec §8.1; manage tabs spec §1.5)', async () => {
  render(<CategoriesCard />)
  const table = await screen.findByRole('table')

  const rules = screen.getByText(
    'The Monthly update lists categories in this order — a pasted column fills them in this order too. Changing a kind recomputes all history.',
  )
  expect(rules.className).toBe('drill-hint form-rules')
  // Above the table now: the rule to know before reading or moving a row.
  expect(rules.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /^About The spending matrix's/ }))
  const hint = screen.getByRole('tooltip').textContent
  expect(hint).toContain('Drag a row by its grip to change the order the app lists categories in.')
  // The sentence the rules line shortens, whole and word for word.
  expect(hint).toContain(
    'The Monthly update lists categories in this order — a spreadsheet column pasted there fills them in this order too.',
  )
})

it('reserves its loaded height while the list is on the wire (2026-09-13 spec §9)', () => {
  vi.mocked(fetchCategories).mockReturnValue(new Promise<CategoryOut[]>(() => {}))
  render(<CategoriesCard />)
  expect((document.querySelector('.settings-ghost') as HTMLElement).dataset.ghostHeight).toBe('565')
})

// --- the list first, the form on demand in a dialog (2026-12-08 manage tabs spec §1.2, §3.4; 2026-12-09
// dialog surfaces spec #7, §3.3, §10.1) ---

it('opens the add form from the "+ New category" slot in a small dialog, and Close hands the caret back, the draft kept (dialog surfaces spec #7)', async () => {
  render(<CategoriesCard />)
  const table = await screen.findByRole('table')
  const form = categoryForm()
  // Never unmounted: closed, the form waits in the dialog layer's hidden holder, its own `hidden` kept.
  expect(form.hidden).toBe(true)
  expect(parked(form)).toBe(true)
  expect(form.className).toBe('form-inset') // no inset fill in a dialog (D26)
  noDialog()
  // The list first, then the slot: a dialog trigger.
  expectInDocumentOrder(table, slot())
  expect(slot().getAttribute('aria-haspopup')).toBe('dialog')

  fireEvent.click(slot())
  const dialog = dialogOf('New category')
  expect(dialog.classList.contains('dialog-s')).toBe(true)
  // The inset head's words, now the dialog's (the head itself is hidden in a dialog).
  expect(subtitleOf(dialog)).toBe('lands at the end of the list')
  expect(dialog.contains(form)).toBe(true)
  expect(form.hidden).toBe(false)
  // The slot stays where it stood (spec §3.3, "The slot").
  expect((slot().parentElement as HTMLElement).hidden).toBe(false)
  // The field an Edit focuses too: the form's first input.
  expect(document.activeElement).toBe(nameBox())
  // The grammar travels with the form; the rules line stays above the list, in the page.
  expect(nameBox().closest('label')?.className).toBe('form-field')
  expect(nameBox().closest('.form-fields')).not.toBeNull()
  expect(
    form.querySelector('.form-inset-foot')?.contains(within(dialog).getByRole('button', { name: 'Add category' })),
  ).toBe(true)
  expect(form.querySelector('.form-rules')).toBeNull()

  fireEvent.change(nameBox(), { target: { value: 'Wedding' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close the new category form' }))
  noDialog()
  expect(form.hidden).toBe(true)
  expect(parked(form)).toBe(true)
  expect(document.activeElement).toBe(slot())
  // The draft stays as typed, and the slot says so.
  expect(slot().textContent).toBe('+ New category · draft kept')
  expect(nameBox().value).toBe('Wedding')
})

it('Escape and the dialog’s × put the add form away like Close, keeping the draft (dialog surfaces spec #7)', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')
  openForm()
  fireEvent.change(nameBox(), { target: { value: 'Wedding' } })
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  noDialog()
  expect(categoryForm().hidden).toBe(true)
  expect(document.activeElement).toBe(slot())
  expect(nameBox().value).toBe('Wedding')

  openForm()
  expect(nameBox().value).toBe('Wedding')
  fireEvent.click(within(dialogOf('New category')).getByRole('button', { name: 'Close' }))
  noDialog()
  expect(document.activeElement).toBe(slot())
  expect(nameBox().value).toBe('Wedding')
})

it('an Edit opens the dialog as "Edit category", naming the row; it has Cancel, not Close, and Escape, × and Cancel each fold it back to the row’s Edit (dialog surfaces spec #7)', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')
  const edit = screen.getByRole('button', { name: 'Edit Groceries' })
  fireEvent.click(edit)
  const form = categoryForm()
  const dialog = dialogOf('Edit category')
  expect(dialog.classList.contains('dialog-s')).toBe(true)
  expect(subtitleOf(dialog)).toBe('Groceries')
  expect(dialog.contains(form)).toBe(true)
  // An edit has Cancel; Close is add mode's.
  expect(screen.queryByRole('button', { name: 'Close the new category form', hidden: true })).toBeNull()
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeTruthy()
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  noDialog()
  expect(document.activeElement).toBe(edit)
  expect(form.hidden).toBe(true)

  fireEvent.click(edit)
  fireEvent.click(within(dialogOf('Edit category')).getByRole('button', { name: 'Close' }))
  noDialog()
  expect(document.activeElement).toBe(edit)

  fireEvent.click(edit)
  fireEvent.change(nameBox(), { target: { value: 'Food' } })
  fireEvent.click(within(dialogOf('Edit category')).getByRole('button', { name: 'Cancel' }))
  noDialog()
  expect(document.activeElement).toBe(edit)
  // Nothing was sent, and the edit's text went with it: no add draft is left behind.
  expect(vi.mocked(updateCategory)).not.toHaveBeenCalled()
  expect(slot().textContent).toBe('+ New category')
})

it('while its dialog is open the list under it is inert — no row’s Edit or Delete can be reached, so an edit and an add never share the form (dialog surfaces spec #7, §2.2)', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')
  const edit = screen.getByRole('button', { name: 'Edit Groceries' })
  const remove = screen.getByRole('button', { name: 'Delete Groceries' })

  openForm()
  expect(edit.closest('[inert]')).not.toBeNull()
  expect(remove.closest('[inert]')).not.toBeNull()
  // Under the scrim a row's Edit takes no caret.
  edit.focus()
  expect(document.activeElement).toBe(nameBox())
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  noDialog()
  expect(edit.closest('[inert]')).toBeNull()

  // Nor can the row under edit be deleted from under its own dialog.
  fireEvent.click(edit)
  expect(dialogOf('Edit category')).toBeTruthy()
  expect(remove.closest('[inert]')).not.toBeNull()
  remove.focus()
  expect(document.activeElement).toBe(nameBox())
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  noDialog()
  expect(remove.closest('[inert]')).toBeNull()
  expect(document.activeElement).toBe(edit)
})

it('shows an empty list the slot under its note, never the form by itself (dialog surfaces spec D10)', async () => {
  vi.mocked(fetchCategories).mockResolvedValue([])
  render(<CategoriesCard />)
  const note = await screen.findByText('No categories yet — add the first one below.')
  noDialog()
  const form = categoryForm()
  expect(form.hidden).toBe(true)
  expect(parked(form)).toBe(true)
  expect((slot().parentElement as HTMLElement).hidden).toBe(false)
  expectInDocumentOrder(note, slot())
  // As today, the rules speak only about a list that is there.
  expect(document.querySelector('#categories .form-rules')).toBeNull()
  // The reader presses it.
  fireEvent.click(slot())
  expect(dialogOf('New category').contains(form)).toBe(true)
  expect(document.activeElement).toBe(nameBox())
})

it('closes after an add — the new row revealed, flashed and its Edit given the caret once the dialog has let the page go (dialog surfaces spec D15, §10.1)', async () => {
  vi.mocked(createCategory).mockResolvedValue(WEDDING)
  render(<CategoriesCard />)
  await screen.findByRole('table')
  openForm()
  vi.mocked(fetchCategories).mockResolvedValue([GROCERIES, PETS, TAXES, WEDDING])
  fireEvent.change(nameBox(), { target: { value: 'Wedding' } })
  fireEvent.click(within(dialogOf('New category')).getByRole('button', { name: 'Add category' }))

  // Under browser focus rules only a landing made once the page is live again can take the caret.
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Wedding' })))
  noDialog()
  expect(row(8)?.hasAttribute('data-flash')).toBe(true)
  expect(parked(categoryForm())).toBe(true)
  expect(nameBox().value).toBe('')
  expect(slot().textContent).toBe('+ New category')
})

it('a delete whose neighbour went too hands the caret to the slot while no dialog is open (manage tabs spec §1.2)', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')
  expect(categoryForm().hidden).toBe(true)
  // Pets went in another tab meanwhile: the reload after the delete brings Groceries alone, so the
  // row beside Taxes is gone too, and the form's box is parked.
  vi.mocked(fetchCategories).mockResolvedValue([GROCERIES])
  const remove = screen.getByRole('button', { name: 'Delete Taxes' })
  remove.focus()
  fireEvent.click(remove)
  await waitFor(() => expect(row(7)).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(slot()))
  expect(categoryForm().hidden).toBe(true)
  noDialog()
})

it('deleting the last category hands the caret to the slot under the empty note; no dialog opens by itself (dialog surfaces spec D10)', async () => {
  vi.mocked(fetchCategories).mockResolvedValue([GROCERIES])
  render(<CategoriesCard />)
  await screen.findByRole('table')
  expect(categoryForm().hidden).toBe(true)
  vi.mocked(fetchCategories).mockResolvedValue([])
  const remove = screen.getByRole('button', { name: 'Delete Groceries' })
  remove.focus()
  fireEvent.click(remove)
  await screen.findByText('No categories yet — add the first one below.')
  await waitFor(() => expect(document.activeElement).toBe(slot()))
  noDialog()
  expect(categoryForm().hidden).toBe(true)
})

it('after an edit’s save the dialog closes and the caret waits on the slot while the reload is on the wire, then lands on the saved row — never on <body> (dialog surfaces spec #7, §10.1)', async () => {
  const reload = deferred<CategoryOut[]>()
  vi.mocked(fetchCategories).mockResolvedValueOnce([GROCERIES, PETS, TAXES]).mockReturnValueOnce(reload.promise)
  vi.mocked(updateCategory).mockResolvedValue({ ...GROCERIES, name: 'Food' })
  render(<CategoriesCard />)
  await screen.findByRole('table')
  fireEvent.click(screen.getByRole('button', { name: 'Edit Groceries' }))
  const form = categoryForm()
  fireEvent.change(nameBox(), { target: { value: 'Food' } })
  const save = within(dialogOf('Edit category')).getByRole('button', { name: 'Save category' })
  save.focus()
  fireEvent.click(save)
  // The save has answered and ended the edit; its reload is still on the wire. The dialog has closed
  // and parked its form with the caret on its Save, and handed the caret to the slot.
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(form.hidden).toBe(true)
  expect(vi.mocked(fetchCategories)).toHaveBeenCalledTimes(2)
  expect(document.activeElement).toBe(slot())

  await act(async () => {
    reload.resolve([{ ...GROCERIES, name: 'Food' }, PETS, TAXES])
  })
  // The page's own move still lands: the saved row's Edit, the row flashed.
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Food' })))
  expect(row(5)?.hasAttribute('data-flash')).toBe(true)
  expect(form.hidden).toBe(true)
})

it('holds Close, × and Escape while an add is on the wire, so its status is never put away unseen; once saved the dialog has closed and the new row holds the caret (dialog surfaces spec #7, D15)', async () => {
  const create = deferred<CategoryOut>()
  vi.mocked(createCategory).mockReturnValue(create.promise)
  render(<CategoriesCard />)
  await screen.findByRole('table')
  openForm()
  const dialog = dialogOf('New category')
  const close = () => within(dialog).getByRole('button', { name: 'Close the new category form' }) as HTMLButtonElement
  fireEvent.change(nameBox(), { target: { value: 'Wedding' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add category' }))

  // The add is on the wire (the submit ran, not swallowed): Close and the dialog's × show but go quiet
  // the house way — BusyButton's aria-disabled, never natively disabled — so a press is swallowed; and
  // Escape in the box does nothing — the caret stays where it was.
  expect(vi.mocked(createCategory)).toHaveBeenCalledWith({ name: 'Wedding' })
  expect(close().getAttribute('aria-disabled')).toBe('true')
  expect(close().disabled).toBe(false)
  fireEvent.click(close())
  const x = within(dialog).getByRole('button', { name: 'Close' })
  expect(x.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(x)
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  expect(dialogOf('New category')).toBe(dialog)
  expect(categoryForm().hidden).toBe(false)
  expect(document.activeElement).toBe(nameBox())

  vi.mocked(fetchCategories).mockResolvedValue([GROCERIES, PETS, TAXES, WEDDING])
  await act(async () => {
    create.resolve(WEDDING)
  })
  // Saved and reloaded: the dialog let go (D15), and the new row's Edit holds the caret.
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Wedding' })))
  expect(categoryForm().hidden).toBe(true)
})

it('holds an edit’s Cancel, × and Escape while its save is on the wire, so its refusal never lands in a closed form (dialog surfaces spec #7)', async () => {
  const update = deferred<CategoryOut>()
  vi.mocked(updateCategory).mockReturnValue(update.promise)
  render(<CategoriesCard />)
  await screen.findByRole('table')
  fireEvent.click(screen.getByRole('button', { name: 'Edit Groceries' }))
  const form = categoryForm()
  const dialog = dialogOf('Edit category')
  const cancel = () => within(form).getByRole('button', { name: 'Cancel' }) as HTMLButtonElement
  fireEvent.change(nameBox(), { target: { value: 'Food' } })
  const save = within(dialog).getByRole('button', { name: 'Save category' })
  save.focus()
  fireEvent.click(save)

  // The save is on the wire (the submit ran, not swallowed): Escape in the box does nothing, and Cancel
  // and the dialog's × go quiet the house way — BusyButton's aria-disabled, never natively disabled —
  // their presses swallowed. The dialog stays open, still editing the row, the draft as typed.
  expect(vi.mocked(updateCategory)).toHaveBeenCalledWith(5, { name: 'Food' })
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  expect(dialogOf('Edit category')).toBe(dialog)
  expect(nameBox().value).toBe('Food')
  const x = within(dialog).getByRole('button', { name: 'Close' })
  expect(x.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(x)
  expect(cancel().getAttribute('aria-disabled')).toBe('true')
  expect(cancel().disabled).toBe(false)
  fireEvent.click(cancel())
  expect(dialogOf('Edit category')).toBe(dialog)
  expect(form.hidden).toBe(false)
  expect(document.activeElement).toBe(save)

  // The save lands: the edit ends as today — the dialog closes and the saved row's Edit takes the caret.
  vi.mocked(fetchCategories).mockResolvedValue([{ ...GROCERIES, name: 'Food' }, PETS, TAXES])
  await act(async () => {
    update.resolve({ ...GROCERIES, name: 'Food' })
  })
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Food' })))
  noDialog()
  expect(form.hidden).toBe(true)

  // A fresh edit's Cancel and Escape answer again.
  const editTaxes = screen.getByRole('button', { name: 'Edit Taxes' })
  fireEvent.click(editTaxes)
  expect(cancel().getAttribute('aria-disabled')).toBeNull()
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  noDialog()
  expect(document.activeElement).toBe(editTaxes)
  const editFood = screen.getByRole('button', { name: 'Edit Food' })
  fireEvent.click(editFood)
  fireEvent.click(cancel())
  noDialog()
  expect(form.hidden).toBe(true)
  expect(document.activeElement).toBe(editFood)
})

it('a refused edit stays in its dialog with the server’s sentence in the foot, and Cancel and Escape answer again (dialog surfaces spec #7)', async () => {
  const update = deferred<CategoryOut>()
  vi.mocked(updateCategory).mockReturnValue(update.promise)
  render(<CategoriesCard />)
  await screen.findByRole('table')
  const edit = screen.getByRole('button', { name: 'Edit Groceries' })
  fireEvent.click(edit)
  const form = categoryForm()
  const dialog = dialogOf('Edit category')
  const cancel = () => within(form).getByRole('button', { name: 'Cancel' }) as HTMLButtonElement
  fireEvent.change(nameBox(), { target: { value: 'Taxes' } })
  const save = within(dialog).getByRole('button', { name: 'Save category' })
  save.focus()
  fireEvent.click(save)
  expect(cancel().getAttribute('aria-disabled')).toBe('true')

  await act(async () => {
    update.reject(new ApiError("category 'taxes' already exists", 409))
  })
  // Refused: the edit is still open on its row, the draft as typed, and the server's own sentence
  // stands in the form's foot — in the dialog it answers, still open.
  const refusal = await within(dialog).findByRole('alert')
  expect(refusal.textContent).toBe("category 'taxes' already exists")
  expect(form.querySelector('.form-inset-foot')?.contains(refusal)).toBe(true)
  expect(dialogOf('Edit category')).toBe(dialog)
  expect(form.hidden).toBe(false)
  expect(nameBox().value).toBe('Taxes')
  // The hold ended with the save: Cancel is offered again, and Escape cancels — back to the row — once
  // Discard answers: the typed name is unsaved, so Escape asks first (2026-12-09 dialog polish D35).
  expect(cancel().getAttribute('aria-disabled')).toBeNull()
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  expect(screen.getByRole('alertdialog', { name: 'Discard your changes?' })).toBeTruthy()
  expect(dialogOf('Edit category')).toBe(dialog)
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
  await act(async () => {})
  noDialog()
  expect(form.hidden).toBe(true)
  expect(document.activeElement).toBe(edit)
})

it('a delete on the wire leaves the add dialog’s Close and × alone — the hold is the form’s own save, not the card’s requests (dialog surfaces spec #7)', async () => {
  const removal = deferred<{ batchId: string | null }>()
  vi.mocked(deleteCategory).mockReturnValue(removal.promise)
  render(<CategoriesCard />)
  await screen.findByRole('table')
  // The list is live until a dialog opens: the delete first, then the slot.
  fireEvent.click(screen.getByRole('button', { name: 'Delete Taxes' }))

  // The delete is on the wire and the card is busy — the rows' controls wait for it…
  expect(vi.mocked(deleteCategory)).toHaveBeenCalledWith(7)
  expect(screen.getByRole('button', { name: 'Delete Groceries' }).getAttribute('aria-disabled')).toBe('true')
  // …but it writes nothing to the form, so the add dialog's Close and × are not held, and Close puts
  // it away.
  openForm()
  const dialog = dialogOf('New category')
  const close = within(dialog).getByRole('button', { name: 'Close the new category form' })
  expect(close.getAttribute('aria-disabled')).toBeNull()
  expect(within(dialog).getByRole('button', { name: 'Close' }).getAttribute('aria-disabled')).toBeNull()
  fireEvent.click(close)
  noDialog()
  expect(categoryForm().hidden).toBe(true)

  vi.mocked(fetchCategories).mockResolvedValue([GROCERIES, PETS])
  await act(async () => {
    removal.resolve({ batchId: null })
  })
  await waitFor(() => expect(row(7)).toBeNull())
})

it('an Undo pressed on a toast while the add dialog is open lands on its row only once the dialog has let the page go (dialog surfaces spec §10.1)', async () => {
  vi.mocked(updateCategoryLogged).mockResolvedValue({ data: { ...GROCERIES, is_active: false }, batchId: 'retire-batch' })
  render(<ToastProvider><CategoriesCard /></ToastProvider>)
  await screen.findByRole('table')
  vi.mocked(fetchCategories).mockResolvedValue([{ ...GROCERIES, is_active: false }, PETS, TAXES])
  fireEvent.click(screen.getByRole('button', { name: 'Retire Groceries' }))
  const undo = await screen.findByRole('button', { name: 'Undo' })
  await screen.findByRole('button', { name: 'Restore Groceries' })

  // The reader opens the add dialog, then presses the toast's Undo — the toasts stand over the dialog.
  openForm()
  fireEvent.change(nameBox(), { target: { value: 'Wedding' } })
  vi.mocked(fetchCategories).mockResolvedValue([GROCERIES, PETS, TAXES])
  fireEvent.click(undo)
  await waitFor(() => expect(vi.mocked(undoBatch)).toHaveBeenCalledWith('retire-batch'))
  await screen.findByText('Restored Groceries')
  await screen.findByRole('button', { name: 'Retire Groceries' })
  // Restored under the dialog: the page is inert, so the landing waits — no flash behind the scrim, and
  // the caret stays in the dialog with the draft.
  expect(dialogOf('New category')).toBeTruthy()
  expect(row(5)?.hasAttribute('data-flash')).toBe(false)
  expect(document.activeElement).toBe(nameBox())

  // The dialog lets go: the restored row is revealed, flashed and its Edit takes the caret.
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  noDialog()
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Groceries' })))
  expect(row(5)?.hasAttribute('data-flash')).toBe(true)
  expect(nameBox().value).toBe('Wedding')
})
