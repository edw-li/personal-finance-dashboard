import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import type { AccountOut, ActivityBatch, PersonOut, PortfolioAccountOut } from '../../types/api'
import { REORDER_INSTRUCTIONS } from '../reorder/reorderMath'
import ToastProvider from '../ToastProvider'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { ConfirmProvider } from '../feedback/confirm'
import NetWorthAccountsCard from './AccountsCard'
import PortfolioAccountsCard from './PortfolioAccountsCard'
import { expectInDocumentOrder } from '../../testing/domOrder'
import { installRealisticFocus } from '../../testing/realisticFocus'

/** The two cards as the Settings page renders them, inside the detail panel provider (App.tsx), whose
 *  dialog layer holds the roster's form (2026-12-09 dialog surfaces spec #6), under the confirm provider
 *  that asks before an unsaved edit is put away (2026-12-09 dialog polish D35). Toasts stand outside it,
 *  as in the app. */
function AccountsCard({ people, onRosterChange }: { people: PersonOut[]; onRosterChange?: () => void }) {
  return (
    <ConfirmProvider>
      <DetailPanelProvider>
        <NetWorthAccountsCard people={people} onRosterChange={onRosterChange} />
        <PortfolioAccountsCard people={people} />
      </DetailPanelProvider>
    </ConfirmProvider>
  )
}

vi.mock('../../api/netWorth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/netWorth')>()),
  fetchAccounts: vi.fn(),
  createAccount: vi.fn(),
  updateAccount: vi.fn(),
  updateAccountLogged: vi.fn(),
  deleteAccount: vi.fn(),
  reorderAccounts: vi.fn(),
}))
import {
  createAccount,
  deleteAccount,
  fetchAccounts,
  reorderAccounts,
  updateAccount,
  updateAccountLogged,
} from '../../api/netWorth'
vi.mock('../../api/portfolio', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/portfolio')>()),
  fetchPortfolioAccounts: vi.fn(),
  patchPortfolioAccount: vi.fn(),
}))
import { fetchPortfolioAccounts, patchPortfolioAccount } from '../../api/portfolio'
vi.mock('../../api/lifecycle', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/lifecycle')>()),
  undoBatch: vi.fn(),
}))
import { undoBatch } from '../../api/lifecycle'

const ME: PersonOut = { id: 1, name: 'Me', is_primary: true }
const PARTNER: PersonOut = { id: 2, name: 'Partner', is_primary: false }

const CHECKING: AccountOut = {
  id: 10,
  name: 'Joint Checking',
  slug: 'joint-checking',
  group: 'cash',
  sort_order: 1,
  is_active: true,
  is_component: false,
  parent_account_id: null,
  person_id: null,
}
const HSA: AccountOut = {
  id: 11,
  name: 'Fidelity HSA',
  slug: 'fidelity-hsa',
  group: 'pre_tax',
  sort_order: 2,
  is_active: true,
  is_component: false,
  parent_account_id: null,
  person_id: 1,
}
// The 401(k) shape production actually has (spec §0): a parent whose balance is nothing but
// the sum of its components, typed by hand every month for 37 months.
const TRAD: AccountOut = {
  id: 20,
  name: 'Fidelity Traditional 401(k)',
  slug: 'fidelity-traditional-401k',
  group: 'pre_tax',
  sort_order: 3,
  is_active: true,
  is_component: false,
  parent_account_id: null,
  person_id: 1,
}
const TRAD_PRETAX: AccountOut = {
  id: 21,
  name: 'Traditional pre-tax',
  slug: 'traditional-pre-tax',
  group: 'pre_tax',
  sort_order: 4,
  is_active: true,
  is_component: true,
  parent_account_id: 20,
  person_id: 1,
}
const TRAD_MATCH: AccountOut = {
  id: 22,
  name: 'Traditional employer match',
  slug: 'traditional-employer-match',
  group: 'pre_tax',
  sort_order: 5,
  is_active: true,
  is_component: true,
  parent_account_id: 20,
  person_id: 1,
}
// Two ways to belong to nothing: no parent at all, and a parent that has been retired.
const ORPHAN: AccountOut = {
  id: 23,
  name: 'Old rollover slice',
  slug: 'old-rollover-slice',
  group: 'pre_tax',
  sort_order: 6,
  is_active: true,
  is_component: true,
  parent_account_id: null,
  person_id: 1,
}
const CLOSED_PARENT: AccountOut = {
  id: 24,
  name: 'Closed 401(k)',
  slug: 'closed-401k',
  group: 'pre_tax',
  sort_order: 7,
  is_active: false,
  is_component: false,
  parent_account_id: null,
  person_id: 1,
}
const CLOSED_SLICE: AccountOut = {
  id: 25,
  name: 'Closed 401(k) pre-tax',
  slug: 'closed-401k-pre-tax',
  group: 'pre_tax',
  sort_order: 8,
  is_active: true,
  is_component: true,
  parent_account_id: 24,
  person_id: 1,
}
const BROKERAGE: PortfolioAccountOut = { id: 30, label: 'Fidelity Brokerage', person_id: 1 }
const JOINT_ROTH: PortfolioAccountOut = { id: 31, label: 'Joint Roth', person_id: null }
// A component whose parent is itself a component: nestComponents nests one level and leaves
// this row out, so the roster has to keep it on its own (reorder spec §4.2).
const SLICE_OF_SLICE: AccountOut = {
  id: 26,
  name: 'Pre-tax slice of a slice',
  slug: 'pre-tax-slice-of-a-slice',
  group: 'pre_tax',
  sort_order: 9,
  is_active: true,
  is_component: true,
  parent_account_id: 21,
  person_id: 1,
}
// A component filed in ANOTHER group than its parent (Taxable vs the Pre-tax 401(k)): it is
// top-level in its own group (reorder spec §9).
const SWEEP: AccountOut = {
  id: 40,
  name: 'Brokerage sweep',
  slug: 'brokerage-sweep',
  group: 'taxable',
  sort_order: 10,
  is_active: true,
  is_component: true,
  parent_account_id: 20,
  person_id: 1,
}
const SCHWAB: AccountOut = {
  id: 41,
  name: 'Schwab Brokerage',
  slug: 'schwab-brokerage',
  group: 'taxable',
  sort_order: 11,
  is_active: true,
  is_component: false,
  parent_account_id: null,
  person_id: 1,
}
// The roster most reorder tests stand on: Cash holds one account; Pre-tax holds the HSA and
// the 401(k), which carries its two components.
const ROSTER = [CHECKING, HSA, TRAD, TRAD_PRETAX, TRAD_MATCH]
// The change log's answer to an Undo (POST /activity/batches/{id}/undo).
const UNDONE: ActivityBatch = {
  type: 'batch',
  batch_id: 'undo-2',
  at: '2026-09-23T12:00:00Z',
  source: 'undo',
  actor: 'admin@example.com',
  label: 'Undid: Moved account Fidelity Traditional 401(k)',
  month: null,
  rows: 5,
  undoable: true,
  undone_by: null,
}
// R1's stale-list sentence for this route (2026-09-23 reorder spec §8.3).
const STALE = 'The accounts changed since this list was loaded — nothing was moved.'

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
  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING, HSA])
  vi.mocked(createAccount).mockResolvedValue(CHECKING)
  vi.mocked(updateAccount).mockResolvedValue(HSA)
  vi.mocked(updateAccountLogged).mockResolvedValue({ data: HSA, batchId: 'retire-batch' })
  vi.mocked(deleteAccount).mockResolvedValue({ batchId: null })
  vi.mocked(fetchPortfolioAccounts).mockResolvedValue([BROKERAGE, JOINT_ROTH])
  vi.mocked(patchPortfolioAccount).mockResolvedValue({ ...BROKERAGE, person_id: 2 })
  vi.mocked(reorderAccounts).mockResolvedValue({
    data: [CHECKING, TRAD, TRAD_PRETAX, TRAD_MATCH, HSA],
    batchId: 'batch-9',
  })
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

// Every roster assertion is scoped to the NET-WORTH table: account names are also options
// in the parent select, owner names are also options in both owner selects, and the card
// now carries a second table (Portfolio accounts).
const roster = () => within(screen.getByRole('table', { name: 'Net-worth accounts' }))

const grip = (name: string) => screen.getByRole('button', { name: `Reorder ${name}` })
/** The keyboard reorder (spec §2.4): each key pressed on the row's grip, in order. */
function press(name: string, ...keys: string[]) {
  for (const key of keys) fireEvent.keyDown(grip(name), { key })
}
/** The roster's account rows by id, top to bottom — the group headings left out. */
const rowIds = () =>
  [...document.querySelectorAll('.accounts-table tbody tr[data-reorder-id]')].map((row) =>
    row.getAttribute('data-reorder-id'),
  )
const row = (id: number) =>
  document.querySelector(`.accounts-table tbody tr[data-reorder-id="${id}"]`)
const headings = () =>
  [...document.querySelectorAll('.accounts-table tr.accounts-group-row > th')].map(
    (th) => th.textContent,
  )
/** The card's reorder live region (the toast layer's alert region is a <div>). */
const live = () => document.querySelector('span[aria-live="assertive"]')?.textContent ?? ''
/** The add/edit form, found through its first box: a label query reaches a parked form too. */
const nameBox = () => screen.getByLabelText('Account name') as HTMLInputElement
const accountForm = () => nameBox().closest('form') as HTMLFormElement
/** The "+ New account" slot. "· draft kept" may trail its name; it never hides (dialog surfaces spec §3.3). */
const slot = () => screen.getByRole('button', { name: /^\+ New account/ })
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
  expect(dialogOf('New account').contains(accountForm())).toBe(true)
  expect(accountForm().hidden).toBe(false)
}

it('opens the account editor in its dialog, cancels with Escape and saves back to the row — flashed, its Edit focused once the dialog has closed (dialog surfaces spec #6)', async () => {
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  const edit = screen.getByRole('button', { name: 'Edit Fidelity HSA' })
  expect(edit.getAttribute('aria-haspopup')).toBe('dialog')
  fireEvent.click(edit)
  const name = screen.getByLabelText('Account name') as HTMLInputElement
  expect(dialogOf('Edit account').contains(name)).toBe(true)
  expect(document.activeElement).toBe(name)
  expect(name.selectionEnd).toBe(name.value.length)
  // The row under edit stays marked in the roster under the dialog.
  expect(edit.closest('tr')?.getAttribute('aria-current')).toBe('true')
  fireEvent.keyDown(name, { key: 'Escape' })
  noDialog()
  expect(document.activeElement).toBe(edit)
  fireEvent.click(edit)
  fireEvent.change(screen.getByLabelText('Account name'), { target: { value: 'Fidelity HSA (renamed)' } })
  fireEvent.click(within(dialogOf('Edit account')).getByRole('button', { name: 'Save account' }))
  await waitFor(() => expect(edit.closest('tr')?.hasAttribute('data-flash')).toBe(true))
  noDialog()
  // Under browser focus rules only a landing made once the page is live again can take the caret.
  expect(document.activeElement).toBe(edit)
})

it('deletes an account through its batch and restores its original id', async () => {
  vi.mocked(deleteAccount).mockResolvedValue({ batchId: 'delete-account' })
  render(<ToastProvider><AccountsCard people={[ME]} /></ToastProvider>)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING])
  const remove = screen.getByRole('button', { name: 'Delete Fidelity HSA' })
  remove.focus()
  fireEvent.click(remove)
  const undo = await screen.findByRole('button', { name: 'Undo' })
  expect(screen.queryByRole('button', { name: 'Delete Fidelity HSA' })).toBeNull()
  // The caret the deleted row took with it lands on its neighbour's kebab, across the group line too:
  // Delete sits in the row's menu, which a browser cannot focus while it is closed (2026-12-16 secondary
  // tabs UX spec §3.2).
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions for Joint Checking' }))
  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING, HSA])
  fireEvent.click(undo)
  await waitFor(() => expect(document.querySelector('[data-settings-row="11"]')?.hasAttribute('data-flash')).toBe(true))
  expect(undoBatch).toHaveBeenCalledWith('delete-account')
  // …and an Undo puts it on the restored row's kebab (spec §3.2).
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions for Fidelity HSA' }))
})

// Quiet rows (2026-12-16 secondary tabs UX spec §3.1, §3.4): the status pill speaks only for the exception.
it('prints only the Retired pill, and draws the Status column only while a listed account is retired', async () => {
  render(<ToastProvider><AccountsCard people={[ME]} /></ToastProvider>)
  const table = await screen.findByRole('table', { name: 'Net-worth accounts' })
  const headers = () => [...table.querySelectorAll('thead th')].map((th) => th.textContent)
  expect(headers()).toEqual(['', 'Account', 'Owner', 'Roll-up', ''])
  expect(within(table).queryByText('Active')).toBeNull()

  vi.mocked(updateAccountLogged).mockResolvedValue({ data: { ...HSA, is_active: false }, batchId: 'retire-batch' })
  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING, { ...HSA, is_active: false }])
  fireEvent.click(screen.getByRole('button', { name: 'Retire Fidelity HSA' }))
  await waitFor(() => expect(headers()).toEqual(['', 'Account', 'Owner', 'Roll-up', 'Status', '']))
  const cells = (id: number) => [...(document.querySelector(`[data-settings-row="${id}"]`)?.children ?? [])]
  expect(cells(11)[4]?.textContent).toBe('Retired')
  expect(cells(10)[4]?.textContent).toBe('')
  expect(within(table).queryByText('Active')).toBeNull()
  for (const heading of table.querySelectorAll<HTMLTableCellElement>('tr.accounts-group-row > th')) {
    expect(heading.colSpan).toBe(6)
  }
})

it('arranges each row as Edit, then Retire / Restore and Delete in the row’s menu, Delete last (spec §3.4)', async () => {
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  const menu = screen.getByRole('group', { name: 'More actions for Fidelity HSA' })
  expect([...menu.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'))).toEqual([
    'Retire Fidelity HSA',
    'Delete Fidelity HSA',
  ])
  const more = screen.getByRole('button', { name: 'More actions for Fidelity HSA' })
  expect(screen.getByRole('button', { name: 'Edit Fidelity HSA' }).nextElementSibling).toBe(more)
  // The actions cell is a table cell holding the group, never a flex box of loose buttons (spec §3.1).
  expect(more.closest('td')?.firstElementChild?.className).toBe('row-actions-group')
})

it('renders the roster with owner names, joint spelled out', async () => {
  render(<AccountsCard people={[ME, PARTNER]} />)
  const table = within(await screen.findByRole('table', { name: 'Net-worth accounts' }))

  expect(table.getByText('Joint Checking')).toBeTruthy()
  // A NULL owner is JOINT, never a blank cell: the migration backfilled every
  // pre-existing account, so an unset owner is a deliberate statement.
  expect(table.getByText('Joint')).toBeTruthy()
  expect(table.getByText('Me')).toBeTruthy()
  // The group is said ONCE, by the heading row over its accounts — no per-row Group column
  // (reorder spec §4.2).
  expect(table.getByText('Pre-tax').closest('tr')?.className).toBe('accounts-group-row')
})

it('tells the page the roster moved after a write, and not on its first read', async () => {
  const onRosterChange = vi.fn()
  render(<AccountsCard people={[ME, PARTNER]} onRosterChange={onRosterChange} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  expect(onRosterChange).not.toHaveBeenCalled()
  openForm()
  fireEvent.change(screen.getByLabelText('Account name'), { target: { value: 'Partner 401(k)' } })
  fireEvent.change(screen.getByLabelText('Group'), { target: { value: 'pre_tax' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add account' }))
  await waitFor(() => expect(vi.mocked(createAccount)).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(vi.mocked(fetchAccounts)).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(onRosterChange).toHaveBeenCalledTimes(1))
})

it('creates an account with owner, parent and the component flag', async () => {
  render(<AccountsCard people={[ME, PARTNER]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  openForm()

  fireEvent.change(screen.getByLabelText('Account name'), { target: { value: 'Partner 401(k)' } })
  fireEvent.change(screen.getByLabelText('Group'), { target: { value: 'pre_tax' } })
  fireEvent.change(screen.getByLabelText('Owner'), { target: { value: '2' } })
  fireEvent.change(screen.getByLabelText('Parent account'), { target: { value: '11' } })
  fireEvent.click(screen.getByLabelText('Component of the parent'))
  fireEvent.click(screen.getByRole('button', { name: 'Add account' }))

  await waitFor(() => expect(vi.mocked(createAccount)).toHaveBeenCalledTimes(1))
  // No sort_order key at all: a create that names no position lands at the end of its group
  // (2026-09-23 reorder spec §3.3).
  expect(vi.mocked(createAccount).mock.calls[0][0]).toStrictEqual({
    name: 'Partner 401(k)',
    group: 'pre_tax',
    is_component: true,
    person_id: 2,
    parent_account_id: 11,
  })
  await waitFor(() => expect(vi.mocked(fetchAccounts)).toHaveBeenCalledTimes(2))
})

it('offers no Sort order box: the order is the table’s (reorder spec §4.2)', async () => {
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })

  expect(screen.queryByLabelText('Sort order')).toBeNull()
})

it('moves an account to another group through Edit without naming a position — the server appends it there (reorder spec §3.3)', async () => {
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })

  fireEvent.click(screen.getByRole('button', { name: 'Edit Fidelity HSA' }))
  fireEvent.change(screen.getByLabelText('Group'), { target: { value: 'post_tax' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save account' }))

  await waitFor(() => expect(vi.mocked(updateAccount)).toHaveBeenCalledTimes(1))
  expect(vi.mocked(updateAccount).mock.calls[0]).toStrictEqual([
    11,
    {
      name: 'Fidelity HSA',
      group: 'post_tax',
      is_component: false,
      person_id: 1,
      parent_account_id: null,
    },
  ])
})

it('retags an account to joint with an EXPLICIT null', async () => {
  render(<AccountsCard people={[ME, PARTNER]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })

  fireEvent.click(screen.getByRole('button', { name: 'Edit Fidelity HSA' }))
  expect((screen.getByLabelText('Account name') as HTMLInputElement).value).toBe('Fidelity HSA')
  expect((screen.getByLabelText('Owner') as HTMLSelectElement).value).toBe('1')

  fireEvent.change(screen.getByLabelText('Owner'), { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save account' }))

  await waitFor(() => expect(vi.mocked(updateAccount)).toHaveBeenCalledTimes(1))
  const [id, body] = vi.mocked(updateAccount).mock.calls[0]
  expect(id).toBe(11)
  // The key must SURVIVE: an omitted person_id means "leave the owner alone" server-side,
  // so clearing the select has to send null on purpose.
  expect(Object.keys(body)).toContain('person_id')
  expect(body.person_id).toBeNull()
  // …and the position must NOT ride along: the stored value may predate a drag.
  expect(Object.keys(body)).not.toContain('sort_order')
})

it('retires an account without touching its other columns', async () => {
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })

  fireEvent.click(screen.getByRole('button', { name: 'Retire Fidelity HSA' }))

  // ONLY is_active on the wire: sending the whole row back would let a stale render
  // overwrite a concurrent edit.
  await waitFor(() =>
    expect(vi.mocked(updateAccountLogged)).toHaveBeenCalledWith(11, { is_active: false }),
  )
})

it('deletes a balance-free account', async () => {
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })

  fireEvent.click(screen.getByRole('button', { name: 'Delete Joint Checking' }))

  await waitFor(() => expect(vi.mocked(deleteAccount)).toHaveBeenCalledWith(10))
  await waitFor(() => expect(vi.mocked(fetchAccounts)).toHaveBeenCalledTimes(2))
})

it('surfaces the delete 409 as a toast and keeps the row', async () => {
  vi.mocked(deleteAccount).mockRejectedValue(
    new ApiError('account has 14 balance rows — deactivate it instead', 409),
  )
  render(
    <ToastProvider>
      <AccountsCard people={[ME]} />
    </ToastProvider>,
  )
  await screen.findByRole('table', { name: 'Net-worth accounts' })

  fireEvent.click(screen.getByRole('button', { name: 'Delete Fidelity HSA' }))

  // The server's own sentence — it names the count, which no client paraphrase does — and
  // it rides the TOAST layer because it is about a row far down the table, not the form.
  const toast = await screen.findByText('account has 14 balance rows — deactivate it instead')
  expect(toast.className).toBe('toast-message')
  // A refused delete must not optimistically remove the row, and must not re-fetch.
  expect(roster().getByText('Fidelity HSA')).toBeTruthy()
  expect(vi.mocked(fetchAccounts)).toHaveBeenCalledTimes(1)
})

it('renders a rejected save verbatim in the card error slot', async () => {
  vi.mocked(createAccount).mockRejectedValue(
    new ApiError("account 'joint-checking' already exists", 409),
  )
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  openForm()

  fireEvent.change(screen.getByLabelText('Account name'), { target: { value: 'Joint Checking' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add account' }))

  // In the dialog it answers, which a refusal keeps open (dialog surfaces spec §3.3).
  expect(await within(dialogOf('New account')).findByText("account 'joint-checking' already exists")).toBeTruthy()
})

const portfolioTable = () =>
  within(screen.getByRole('table', { name: 'Portfolio accounts' }))

it('lists the portfolio labels with their owner, joint spelled out', async () => {
  render(<AccountsCard people={[ME, PARTNER]} />)
  await screen.findByRole('table', { name: 'Portfolio accounts' })

  expect(portfolioTable().getByText('Fidelity Brokerage')).toBeTruthy()
  expect(portfolioTable().getByText('Joint Roth')).toBeTruthy()
  // The label is read-only TEXT this batch — it is the positions' identity, and the
  // server refuses to rename it.
  expect(portfolioTable().queryByRole('textbox')).toBeNull()
  // A NULL owner selects the Joint option, never a blank one.
  expect((screen.getByLabelText('Owner for Fidelity Brokerage') as HTMLSelectElement).value).toBe('1')
  expect((screen.getByLabelText('Owner for Joint Roth') as HTMLSelectElement).value).toBe('')
})

it('retags a portfolio account ON CHANGE with person_id alone', async () => {
  render(<AccountsCard people={[ME, PARTNER]} />)
  await screen.findByRole('table', { name: 'Portfolio accounts' })

  fireEvent.change(screen.getByLabelText('Owner for Fidelity Brokerage'), {
    target: { value: '2' },
  })

  await waitFor(() => expect(vi.mocked(patchPortfolioAccount)).toHaveBeenCalledTimes(1))
  expect(vi.mocked(patchPortfolioAccount).mock.calls[0]).toEqual([30, { person_id: 2 }])
  // The round trip re-reads the roster rather than trusting the local select.
  await waitFor(() => expect(vi.mocked(fetchPortfolioAccounts)).toHaveBeenCalledTimes(2))
  // ONLY person_id on the wire: labels are immutable and sending them back would let a
  // stale render overwrite a concurrent edit (the card's toggleActive rule).
  expect(Object.keys(vi.mocked(patchPortfolioAccount).mock.calls[0][1])).toEqual(['person_id'])
})

it('retags a portfolio account to joint with an EXPLICIT null', async () => {
  render(<AccountsCard people={[ME, PARTNER]} />)
  await screen.findByRole('table', { name: 'Portfolio accounts' })

  fireEvent.change(screen.getByLabelText('Owner for Fidelity Brokerage'), {
    target: { value: '' },
  })

  await waitFor(() => expect(vi.mocked(patchPortfolioAccount)).toHaveBeenCalledTimes(1))
  const body = vi.mocked(patchPortfolioAccount).mock.calls[0][1]
  // The key must SURVIVE: an omitted person_id means "leave the owner alone" server-side.
  expect(Object.keys(body)).toContain('person_id')
  expect(body.person_id).toBeNull()
})

it('names the default owner for labels typed on a transaction', async () => {
  render(<AccountsCard people={[ME, PARTNER]} />)
  await screen.findByRole('table', { name: 'Portfolio accounts' })

  // The one honesty note the spec requires (§6): a new label is created silently, owned by
  // the primary person, and this table is where it is re-tagged.
  expect(
    screen.getByText(
      'A new account label typed on a transaction or dividend is created owned by Me — ' +
        're-tag it here. The labels themselves are fixed: they identify the positions.',
    ),
  ).toBeTruthy()
})

it('keeps the net-worth roster alive when the portfolio labels fail to load', async () => {
  vi.mocked(fetchPortfolioAccounts).mockRejectedValue(
    new ApiError('portfolio accounts unavailable', 503),
  )
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })

  // Two tables from two routers: one being down must not empty the other.
  expect(
    await screen.findByText(
      "Couldn't load the portfolio accounts — the server had a problem (HTTP 503)",
    ),
  ).toBeTruthy()
  expect(roster().getByText('Fidelity HSA')).toBeTruthy()
  expect(screen.queryByRole('table', { name: 'Portfolio accounts' })).toBeNull()
})

it('says which rows are typed and which are summed', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING, TRAD, TRAD_PRETAX, TRAD_MATCH])
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })

  expect(roster().getByRole('columnheader', { name: 'Roll-up' })).toBeTruthy()
  // A parent with components has no balance of its own — it IS its components (spec §5).
  expect(roster().getByText('derived: 2 components')).toBeTruthy()
  expect(roster().getAllByText('component of Fidelity Traditional 401(k)')).toHaveLength(2)
  // A plain account is neither summed nor summed into: only Joint Checking reads '—'.
  expect(roster().getAllByText('—')).toHaveLength(1)
})

it('flags a component whose parent is missing or retired', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue([ORPHAN, CLOSED_PARENT, CLOSED_SLICE])
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })

  // Net worth sums the NON-component rows, so a component only reaches a total through a
  // present, active parent. Both of these reach none at all.
  const cues = roster().getAllByText('unlinked component — counts nowhere')
  expect(cues).toHaveLength(2)
  // Amber rides a class (--warn in the sheet); the SENTENCE is the channel that always
  // works — colour is never alone.
  expect(cues[0].className).toBe('accounts-link-note is-unlinked')
  // A retired parent still says how many rows roll into it, singular.
  expect(roster().getByText('derived: 1 component')).toBeTruthy()
  // …and it is still listed, so its component stays nested under it; the parentless one is
  // top-level (reorder spec §9).
  expect(rowIds()).toEqual(['23', '24', '25'])
  expect(row(25)?.classList.contains('component-row')).toBe(true)
  expect(row(23)?.classList.contains('component-row')).toBe(false)
})

it('still names a parent the component flag forgot', async () => {
  // A link without the flag: the half-set pair Task 4 and lane B refuse from now on. The
  // roster must not hide a link it can see, and must not claim a roll-up either.
  vi.mocked(fetchAccounts).mockResolvedValue([TRAD, { ...TRAD_PRETAX, is_component: false }])
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })

  expect(roster().getByText('parent: Fidelity Traditional 401(k)')).toBeTruthy()
  // And the parent is NOT derived: `derived_parent_balances` skips a child that is not
  // flagged `is_component`, so the server never sums this link and the wizard still asks for
  // the parent's balance by hand. "derived: 1 component" here would promise a roll-up that
  // nothing performs.
  expect(roster().getByText('—')).toBeTruthy()
  expect(roster().queryByText('derived: 1 component')).toBeNull()
})

it('refuses a component with no parent, in the server\'s own sentence', async () => {
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  openForm()

  fireEvent.change(screen.getByLabelText('Account name'), {
    target: { value: 'Traditional slice' },
  })
  fireEvent.click(screen.getByLabelText('Component of the parent'))
  fireEvent.click(screen.getByRole('button', { name: 'Add account' }))

  expect(
    await screen.findByText(
      'is_component needs parent_account_id — name the account it folds into',
    ),
  ).toBeTruthy()
  // Refused BEFORE the round trip, and lane B's 422 says the same words — the reader never
  // meets two spellings of one rule. The reveal lands on the parent select in the dialog, still open.
  expect(document.activeElement).toBe(screen.getByLabelText('Parent account'))
  expect(dialogOf('New account').contains(document.activeElement)).toBe(true)
  expect(vi.mocked(createAccount)).not.toHaveBeenCalled()
})

it('refuses a parent link with no component flag, in the server\'s own sentence', async () => {
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  openForm()

  fireEvent.change(screen.getByLabelText('Account name'), {
    target: { value: 'Traditional slice' },
  })
  fireEvent.change(screen.getByLabelText('Parent account'), { target: { value: '11' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add account' }))

  expect(
    await screen.findByText(
      'parent_account_id needs is_component — a linked account must be a component',
    ),
  ).toBeTruthy()
  // The reveal lands on the one checkbox in the dialog, still open.
  expect(document.activeElement).toBe(screen.getByLabelText('Component of the parent'))
  expect(dialogOf('New account').contains(document.activeElement)).toBe(true)
  expect(vi.mocked(createAccount)).not.toHaveBeenCalled()
})

it('clears the refusal as soon as the pair is fixed', async () => {
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  openForm()

  fireEvent.change(screen.getByLabelText('Account name'), {
    target: { value: 'Traditional slice' },
  })
  fireEvent.click(screen.getByLabelText('Component of the parent'))
  fireEvent.click(screen.getByRole('button', { name: 'Add account' }))
  expect(
    await screen.findByText(
      'is_component needs parent_account_id — name the account it folds into',
    ),
  ).toBeTruthy()

  // Unticking removes the half the banner is about, so the banner goes with it: setText's
  // rule for the text fields, extended to the card's one checkbox.
  fireEvent.click(screen.getByLabelText('Component of the parent'))
  expect(
    screen.queryByText(
      'is_component needs parent_account_id — name the account it folds into',
    ),
  ).toBeNull()
})

it('renders a validation error inline with no Retry beside it (motion spec §9)', async () => {
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  openForm()
  fireEvent.submit(screen.getByRole('button', { name: 'Add account' }).closest('form')!)

  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe('Account name is required.')
  // In the dialog it answers, which stays open, its box given the caret.
  expect(dialogOf('New account').contains(alert)).toBe(true)
  expect(document.activeElement).toBe(screen.getByLabelText('Account name'))
  // Retry re-runs the FETCH: here it would invite a re-send of a form the client refused.
  expect(within(alert).queryByRole('button')).toBeNull()
})

it('names the card in the load banner and keeps Retry there', async () => {
  vi.mocked(fetchAccounts)
    .mockRejectedValueOnce(new ApiError('accounts unavailable', 503))
    .mockResolvedValue([CHECKING])
  render(<AccountsCard people={[ME]} />)
  expect(
    await screen.findByText("Couldn't load the accounts — the server had a problem (HTTP 503)"),
  ).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Retry loading the accounts' }))
  expect(await screen.findByRole('table', { name: 'Net-worth accounts' })).toBeTruthy()
})

it('renders a refused retag inline under the labels, with no Retry (motion spec §9)', async () => {
  vi.mocked(patchPortfolioAccount).mockRejectedValue(
    new ApiError('owner must be a household member', 422),
  )
  render(<AccountsCard people={[ME, PARTNER]} />)
  await screen.findByRole('table', { name: 'Portfolio accounts' })

  fireEvent.change(screen.getByLabelText('Owner for Fidelity Brokerage'), {
    target: { value: '2' },
  })

  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe('owner must be a household member')
  // Retry re-runs the labels FETCH; it cannot fix a PATCH the server refused.
  expect(within(alert).queryByRole('button')).toBeNull()
})

it('renders once, after BOTH feeds settle — no roster table before the portfolio labels are in (spec §9)', async () => {
  const accounts = deferred<AccountOut[]>()
  const labels = deferred<PortfolioAccountOut[]>()
  vi.mocked(fetchAccounts).mockReturnValue(accounts.promise)
  vi.mocked(fetchPortfolioAccounts).mockReturnValue(labels.promise)
  render(<AccountsCard people={[ME]} />)
  expect((document.querySelector('.settings-ghost') as HTMLElement).dataset.ghostHeight).toBe('565')
  expect(screen.getByRole('region', { name: 'Portfolio accounts' })).toBeTruthy()
  await act(async () => {
    accounts.resolve([CHECKING])
  })
  // The roster is in, the labels are not: still the ghost — the card used to grow here and again
  // 76ms later, pushing the second table 1118px down the page (audit S-5).
  expect(screen.getByRole('table', { name: 'Net-worth accounts' })).toBeTruthy()
  expect(document.querySelector('.settings-ghost')).not.toBeNull()
  await act(async () => {
    labels.resolve([BROKERAGE])
  })
  expect(await screen.findByRole('table', { name: 'Net-worth accounts' })).toBeTruthy()
  expect(screen.getByRole('table', { name: 'Portfolio accounts' })).toBeTruthy()
  expect(document.querySelector('.settings-ghost')).toBeNull()
})

// --- the grouped, reorderable roster (2026-09-23 reorder spec §4.2) ---

it('groups the roster: one row group per non-empty group, in GROUP_ORDER — not API order — each headed by its label', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue([HSA, CHECKING])
  render(<AccountsCard people={[ME]} />)
  const table = await screen.findByRole('table', { name: 'Net-worth accounts' })

  // Post-tax, Taxable, Equity, Other and Liabilities hold nothing here: no heading for them.
  expect(headings()).toEqual(['Cash', 'Pre-tax'])
  // One <tbody> per group with its heading as the first row: a ROW-group header. A colgroup scope
  // would claim every column below it, and the table has no <colgroup> to scope.
  const bodies = [...table.querySelectorAll('tbody')]
  expect(bodies).toHaveLength(2)
  for (const body of bodies) {
    const heading = body.querySelector('tr.accounts-group-row > th') as HTMLTableCellElement
    expect(body.firstElementChild).toBe(heading.parentElement)
    expect(heading.getAttribute('scope')).toBe('rowgroup')
    // Every listed account is active, so the Status column is not drawn and a heading spans the five
    // that are (2026-12-16 secondary tabs UX spec §3.4).
    expect(heading.colSpan).toBe(5)
  }
  expect(rowIds()).toEqual(['10', '11'])
})

it('draws a grip column; the Group and Sort columns are gone; the portfolio labels are untouched', async () => {
  render(<AccountsCard people={[ME]} />)
  const table = await screen.findByRole('table', { name: 'Net-worth accounts' })

  expect(table.classList.contains('reorder-table')).toBe(true)
  const headers = [...table.querySelectorAll('thead th')]
  // No Status column while every listed account is active (2026-12-16 secondary tabs UX spec §3.4).
  expect(headers.map((th) => th.textContent)).toEqual(['', 'Account', 'Owner', 'Roll-up', ''])
  expect(headers[0].className).toBe('reorder-grip-cell')
  expect(headers[0].getAttribute('aria-hidden')).toBe('true')
  expect(grip('Fidelity HSA').closest('td')?.className).toBe('reorder-grip-cell')
  // The instructions every grip points at, and the live region, sit OUTSIDE the table.
  const instructions = document.getElementById(grip('Fidelity HSA').getAttribute('aria-describedby') ?? '')
  expect(instructions?.textContent).toBe(REORDER_INSTRUCTIONS)
  expect(table.contains(instructions)).toBe(false)
  const region = document.querySelector('span[aria-live="assertive"]')
  expect(region).not.toBeNull()
  expect(table.contains(region)).toBe(false)
  // The Portfolio accounts table is not a reorderable list.
  const labels = screen.getByRole('table', { name: 'Portfolio accounts' })
  expect(within(labels).queryAllByRole('button', { name: /^Reorder / })).toEqual([])
  expect(labels.classList.contains('reorder-table')).toBe(false)
})

it('nests each component under its parent, indented in the Account cell', async () => {
  // The sheet's order lists the components BEFORE their parent; the roster draws them under it.
  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING, TRAD_PRETAX, TRAD_MATCH, TRAD, HSA])
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })

  expect(rowIds()).toEqual(['10', '20', '21', '22', '11'])
  for (const id of [21, 22]) {
    expect(row(id)?.classList.contains('component-row')).toBe(true)
    // The grip stays first; the name cell is the one the indent moves to (settings.css).
    expect(row(id)?.querySelector('td')?.className).toBe('reorder-grip-cell')
    expect(row(id)?.querySelector('td:nth-child(2)')?.className).toBe('accounts-name-cell col-identity')
  }
  expect(row(20)?.classList.contains('component-row')).toBe(false)
  expect(row(11)?.classList.contains('component-row')).toBe(false)
})

it('keeps a component whose parent sits in another group top-level in its own group (spec §9)', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue([TRAD, TRAD_PRETAX, SWEEP, SCHWAB])
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })

  expect(headings()).toEqual(['Pre-tax', 'Taxable'])
  expect(rowIds()).toEqual(['20', '21', '40', '41'])
  expect(row(40)?.classList.contains('component-row')).toBe(false)
  // It moves among its own group's accounts.
  press('Brokerage sweep', ' ')
  expect(live()).toBe('Picked up Brokerage sweep. Position 1 of 2 in Taxable.')
  press('Brokerage sweep', 'Escape')
})

it('a group of one — or a lone component — has a disabled grip (spec §9)', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING, HSA, TRAD, TRAD_PRETAX])
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })

  expect((grip('Joint Checking') as HTMLButtonElement).disabled).toBe(true)
  expect((grip('Traditional pre-tax') as HTMLButtonElement).disabled).toBe(true)
  expect((grip('Fidelity HSA') as HTMLButtonElement).disabled).toBe(false)
  expect((grip('Fidelity Traditional 401(k)') as HTMLButtonElement).disabled).toBe(false)
})

it('a parent carries its components: the rows move at once and ONE PUT names every account in the new order', async () => {
  const save = deferred<{ data: AccountOut[]; batchId: string | null }>()
  vi.mocked(fetchAccounts).mockResolvedValue(ROSTER)
  vi.mocked(reorderAccounts).mockReturnValue(save.promise)
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  expect(rowIds()).toEqual(['10', '11', '20', '21', '22'])

  press('Fidelity Traditional 401(k)', ' ')
  expect(live()).toBe('Picked up Fidelity Traditional 401(k). Position 2 of 2 in Pre-tax.')
  press('Fidelity Traditional 401(k)', 'ArrowUp', ' ')

  // Optimistic: the parent and both components stand above the HSA before the server answers.
  expect(rowIds()).toEqual(['10', '20', '21', '22', '11'])
  expect(vi.mocked(reorderAccounts)).toHaveBeenCalledTimes(1)
  expect(vi.mocked(reorderAccounts)).toHaveBeenCalledWith([10, 20, 21, 22, 11])
  expect(grip('Fidelity HSA').getAttribute('aria-disabled')).toBe('true')

  // The response is the truth — here it also carries a rename made in another tab.
  await act(async () => {
    save.resolve({
      data: [CHECKING, TRAD, TRAD_PRETAX, TRAD_MATCH, { ...HSA, name: 'Fidelity HSA (spouse)' }],
      batchId: 'batch-9',
    })
  })
  expect(rowIds()).toEqual(['10', '20', '21', '22', '11'])
  expect(roster().getByText('Fidelity HSA (spouse)')).toBeTruthy()
  expect(grip('Fidelity HSA (spouse)').getAttribute('aria-disabled')).toBeNull()
})

it('a component moves only among its siblings', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue(ROSTER)
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })

  press('Traditional employer match', ' ')
  expect(live()).toBe(
    "Picked up Traditional employer match. Position 2 of 2 in Fidelity Traditional 401(k)'s components.",
  )
  // Already the last component: down goes nowhere, past its parent's unit or otherwise.
  press('Traditional employer match', 'ArrowDown')
  expect(live()).toBe('Traditional employer match, position 2 of 2.')
  press('Traditional employer match', 'ArrowUp', 'ArrowUp', ' ')

  expect(vi.mocked(reorderAccounts)).toHaveBeenCalledWith([10, 11, 20, 22, 21])
  await waitFor(() => expect(grip('Fidelity HSA').getAttribute('aria-disabled')).toBeNull())
})

it('a retired parent moves with its component, and Home jumps to the top of its group (spec §9)', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue([...ROSTER, CLOSED_PARENT, CLOSED_SLICE])
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  expect(rowIds()).toEqual(['10', '11', '20', '21', '22', '24', '25'])

  press('Closed 401(k)', ' ', 'Home', ' ')

  expect(vi.mocked(reorderAccounts)).toHaveBeenCalledWith([10, 24, 25, 11, 20, 21, 22])
  await waitFor(() => expect(grip('Fidelity HSA').getAttribute('aria-disabled')).toBeNull())
})

it('keeps an account the nesting cannot place listed, with nowhere to go — and still sends it', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue([TRAD, TRAD_PRETAX, SLICE_OF_SLICE, HSA])
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })

  // Last in its group, with the link it carries spelled out in the Roll-up column.
  expect(rowIds()).toEqual(['20', '21', '11', '26'])
  expect(roster().getByText('component of Traditional pre-tax')).toBeTruthy()
  expect((grip('Pre-tax slice of a slice') as HTMLButtonElement).disabled).toBe(true)

  press('Fidelity HSA', ' ', 'ArrowUp', ' ')

  expect(vi.mocked(reorderAccounts)).toHaveBeenCalledWith([11, 20, 21, 26])
  await waitFor(() => expect(grip('Fidelity HSA').getAttribute('aria-disabled')).toBeNull())
})

it('saved: the whole unit flashes and a toast names the account, with Undo (spec §8.1)', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue(ROSTER)
  render(
    <ToastProvider>
      <AccountsCard people={[ME]} />
    </ToastProvider>,
  )
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  press('Fidelity Traditional 401(k)', ' ', 'ArrowUp', ' ')

  const toast = await screen.findByText('Moved Fidelity Traditional 401(k)')
  expect(toast.className).toBe('toast-message')
  expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
  for (const id of [20, 21, 22]) expect(row(id)?.hasAttribute('data-reorder-saved')).toBe(true)
  expect(row(11)?.hasAttribute('data-reorder-saved')).toBe(false)
})

it('Undo reverts through the change log, reloads and says so (spec §4.2)', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue(ROSTER)
  render(
    <ToastProvider>
      <AccountsCard people={[ME]} />
    </ToastProvider>,
  )
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  press('Fidelity Traditional 401(k)', ' ', 'ArrowUp', ' ')
  await screen.findByText('Moved Fidelity Traditional 401(k)')

  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))

  await waitFor(() => expect(vi.mocked(undoBatch)).toHaveBeenCalledWith('batch-9'))
  expect(await screen.findByText('Order restored')).toBeTruthy()
  await waitFor(() => expect(rowIds()).toEqual(['10', '11', '20', '21', '22']))
  expect(vi.mocked(fetchAccounts)).toHaveBeenCalledTimes(2)
})

it("a refused Undo shows the server's own sentence (spec §9)", async () => {
  vi.mocked(fetchAccounts).mockResolvedValue(ROSTER)
  vi.mocked(undoBatch).mockRejectedValue(
    new ApiError('Later changes touched these rows — undo those first', 409),
  )
  render(
    <ToastProvider>
      <AccountsCard people={[ME]} />
    </ToastProvider>,
  )
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  press('Fidelity Traditional 401(k)', ' ', 'ArrowUp', ' ')
  await screen.findByText('Moved Fidelity Traditional 401(k)')

  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))

  const refusal = await screen.findByText('Later changes touched these rows — undo those first')
  expect(refusal.className).toBe('toast-message')
  expect(vi.mocked(fetchAccounts)).toHaveBeenCalledTimes(1)
})

// …and an Undo that fails for any other reason speaks the one §8.1 sentence every reorderable
// list shares.
it('an Undo the server could not run says why, in the shared sentence (spec §8.1)', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue(ROSTER)
  vi.mocked(undoBatch).mockRejectedValue(new ApiError('Service Unavailable', 503))
  render(
    <ToastProvider>
      <AccountsCard people={[ME]} />
    </ToastProvider>,
  )
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  press('Fidelity Traditional 401(k)', ' ', 'ArrowUp', ' ')
  await screen.findByText('Moved Fidelity Traditional 401(k)')

  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))

  const failure = await screen.findByText(
    "Couldn't undo the move — the server had a problem (HTTP 503).",
  )
  expect(failure.className).toBe('toast-message')
})

it('a failed save snaps back to the last server order, says why, and reads the roster again (spec §8.1)', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue(ROSTER)
  vi.mocked(reorderAccounts).mockRejectedValue(new ApiError('database unavailable', 503))
  render(
    <ToastProvider>
      <AccountsCard people={[ME]} />
    </ToastProvider>,
  )
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  press('Fidelity Traditional 401(k)', ' ', 'ArrowUp', ' ')

  const toast = await screen.findByText(
    "Couldn't save the new order — the server had a problem (HTTP 503). The list is back to how it was.",
  )
  expect(toast.className).toBe('toast-message')
  expect(rowIds()).toEqual(['10', '11', '20', '21', '22'])
  // A 5xx can come AFTER the write committed, so the roster is read again: what the table shows
  // is the server's order, whichever it is — and the grips wait for it.
  await waitFor(() => expect(vi.mocked(fetchAccounts)).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(grip('Fidelity HSA').getAttribute('aria-disabled')).toBeNull())
  expect(rowIds()).toEqual(['10', '11', '20', '21', '22'])
})

it("a stale roster (409) shows the server's sentence and reloads the current rows (spec §8.3)", async () => {
  vi.mocked(fetchAccounts)
    .mockResolvedValueOnce(ROSTER)
    .mockResolvedValueOnce([...ROSTER, SCHWAB])
  vi.mocked(reorderAccounts).mockRejectedValue(new ApiError(STALE, 409))
  render(
    <ToastProvider>
      <AccountsCard people={[ME]} />
    </ToastProvider>,
  )
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  press('Fidelity Traditional 401(k)', ' ', 'ArrowUp', ' ')

  const toast = await screen.findByText(STALE)
  expect(toast.className).toBe('toast-message')
  await waitFor(() => expect(rowIds()).toEqual(['10', '11', '20', '21', '22', '41']))
  expect(vi.mocked(fetchAccounts)).toHaveBeenCalledTimes(2)
})

it('a stale-roster 409 that brought no sentence names its status — never an empty toast', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue(ROSTER)
  vi.mocked(reorderAccounts).mockRejectedValue(new ApiError('', 409))
  render(
    <ToastProvider>
      <AccountsCard people={[ME]} />
    </ToastProvider>,
  )
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  press('Fidelity Traditional 401(k)', ' ', 'ArrowUp', ' ')

  const toast = await screen.findByText('HTTP 409')
  expect(toast.className).toBe('toast-message')
  await waitFor(() => expect(vi.mocked(fetchAccounts)).toHaveBeenCalledTimes(2))
})

it('keeps the grips parked until the reload a write started has landed — no drop diffs against rows the write moved past', async () => {
  const reload = deferred<AccountOut[]>()
  vi.mocked(fetchAccounts).mockResolvedValueOnce(ROSTER).mockReturnValueOnce(reload.promise)
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })

  // Saving an edit answers at once; the roster it changed is still on the wire.
  fireEvent.click(screen.getByRole('button', { name: 'Edit Fidelity HSA' }))
  fireEvent.change(screen.getByLabelText('Account name'), { target: { value: 'Fidelity HSA (renamed)' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save account' }))
  await waitFor(() => expect(vi.mocked(fetchAccounts)).toHaveBeenCalledTimes(2))
  expect(grip('Fidelity HSA').getAttribute('aria-disabled')).toBe('true')
  press('Fidelity Traditional 401(k)', ' ', 'ArrowUp', ' ')
  expect(vi.mocked(reorderAccounts)).not.toHaveBeenCalled()

  await act(async () => {
    reload.resolve([CHECKING, { ...HSA, name: 'Fidelity HSA (renamed)' }, TRAD, TRAD_PRETAX, TRAD_MATCH])
  })
  await waitFor(() => expect(grip('Fidelity HSA (renamed)').getAttribute('aria-disabled')).toBeNull())
})

it('an Undo holds the grips until the order it restored is on screen — a drop in that window sends no PUT', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue(ROSTER)
  render(
    <ToastProvider>
      <AccountsCard people={[ME]} />
    </ToastProvider>,
  )
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  press('Fidelity Traditional 401(k)', ' ', 'ArrowUp', ' ')
  await screen.findByText('Moved Fidelity Traditional 401(k)')
  await waitFor(() => expect(grip('Fidelity HSA').getAttribute('aria-disabled')).toBeNull())
  const reload = deferred<AccountOut[]>()
  vi.mocked(fetchAccounts).mockReturnValueOnce(reload.promise)

  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  await screen.findByText('Order restored')

  // The undo has answered; the order it restored is still on the wire. A drop now would diff
  // against the pre-Undo rows and PUT the undone move straight back.
  expect(grip('Fidelity HSA').getAttribute('aria-disabled')).toBe('true')
  press('Fidelity HSA', ' ', 'ArrowUp', ' ')
  expect(vi.mocked(reorderAccounts)).toHaveBeenCalledTimes(1)

  await act(async () => {
    reload.resolve(ROSTER)
  })
  await waitFor(() => expect(grip('Fidelity HSA').getAttribute('aria-disabled')).toBeNull())
  expect(rowIds()).toEqual(['10', '11', '20', '21', '22'])
})

it('an older toast’s Undo overlapping a later save: the grips wait for BOTH, and the overtaken save is read back, not drawn', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue(ROSTER)
  render(
    <ToastProvider>
      <AccountsCard people={[ME]} />
    </ToastProvider>,
  )
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  // A first move, saved, with its Undo on screen.
  press('Fidelity Traditional 401(k)', ' ', 'ArrowUp', ' ')
  await screen.findByText('Moved Fidelity Traditional 401(k)')
  await waitFor(() => expect(grip('Fidelity HSA').getAttribute('aria-disabled')).toBeNull())
  expect(rowIds()).toEqual(['10', '20', '21', '22', '11'])
  // A second move, its save held on the wire…
  const save = deferred<{ data: AccountOut[]; batchId: string | null }>()
  vi.mocked(reorderAccounts).mockReturnValueOnce(save.promise)
  press('Traditional employer match', ' ', 'ArrowUp', ' ')
  expect(rowIds()).toEqual(['10', '20', '22', '21', '11'])
  // …while the first move's Undo runs, and the reload after it lands.
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  await screen.findByText('Order restored')
  await waitFor(() => expect(rowIds()).toEqual(['10', '11', '20', '21', '22']))
  // The Undo is done, the second save is not: the grips stay parked.
  expect(grip('Fidelity HSA').getAttribute('aria-disabled')).toBe('true')

  // The save answers last. Its answer is older than the reload's (asked for before it), so it is
  // not drawn — and since it may have committed after that reload read, the roster is read again.
  const reread = deferred<AccountOut[]>()
  vi.mocked(fetchAccounts).mockReturnValueOnce(reread.promise)
  await act(async () => {
    save.resolve({ data: [CHECKING, TRAD, TRAD_MATCH, TRAD_PRETAX, HSA], batchId: 'batch-10' })
  })
  expect(rowIds()).toEqual(['10', '11', '20', '21', '22'])
  expect(grip('Fidelity HSA').getAttribute('aria-disabled')).toBe('true')
  await act(async () => {
    reread.resolve([CHECKING, TRAD, TRAD_MATCH, TRAD_PRETAX, HSA])
  })
  await waitFor(() => expect(grip('Fidelity HSA').getAttribute('aria-disabled')).toBeNull())
  expect(rowIds()).toEqual(['10', '20', '22', '21', '11'])
  expect(vi.mocked(fetchAccounts)).toHaveBeenCalledTimes(3)
})

it('parks the grips while the roster on screen failed to reload, until a Retry brings it back', async () => {
  vi.mocked(fetchAccounts)
    .mockResolvedValueOnce(ROSTER)
    .mockRejectedValueOnce(new ApiError('accounts unavailable', 503))
    .mockResolvedValue(ROSTER)
  vi.mocked(reorderAccounts).mockRejectedValue(new ApiError('database unavailable', 503))
  render(
    <ToastProvider>
      <AccountsCard people={[ME]} />
    </ToastProvider>,
  )
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  press('Fidelity Traditional 401(k)', ' ', 'ArrowUp', ' ')

  // The save failed and so did the read after it: the rows on screen may be behind the server,
  // and a drop diffed against them would PUT an order nobody chose.
  expect(
    await screen.findByText("Couldn't load the accounts — the server had a problem (HTTP 503)"),
  ).toBeTruthy()
  await waitFor(() => expect(vi.mocked(fetchAccounts)).toHaveBeenCalledTimes(2))
  expect(grip('Fidelity HSA').getAttribute('aria-disabled')).toBe('true')

  fireEvent.click(screen.getByRole('button', { name: 'Retry loading the accounts' }))
  await waitFor(() => expect(grip('Fidelity HSA').getAttribute('aria-disabled')).toBeNull())
})

it('parks every grip while another request of the roster is in flight (spec §4.1 Busy)', async () => {
  const patch = deferred<{ data: AccountOut; batchId: string | null }>()
  vi.mocked(fetchAccounts).mockResolvedValue(ROSTER)
  vi.mocked(updateAccountLogged).mockReturnValue(patch.promise)
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  expect(grip('Fidelity HSA').getAttribute('aria-disabled')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Retire Fidelity HSA' }))

  expect(grip('Fidelity HSA').getAttribute('aria-disabled')).toBe('true')
  expect(grip('Traditional pre-tax').getAttribute('aria-disabled')).toBe('true')
  // Parked, not disabled: the grip keeps its focus and lifts nothing.
  expect((grip('Fidelity HSA') as HTMLButtonElement).disabled).toBe(false)
  press('Fidelity Traditional 401(k)', ' ')
  expect(live()).toBe('')

  await act(async () => {
    patch.resolve({ data: { ...HSA, is_active: false }, batchId: null })
  })
  await waitFor(() => expect(grip('Fidelity HSA').getAttribute('aria-disabled')).toBeNull())
})

it('holds every roster button while a row is lifted — the portfolio labels stay live', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue(ROSTER)
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  const edit = () => screen.getByRole('button', { name: 'Edit Traditional pre-tax' }) as HTMLButtonElement

  press('Fidelity HSA', ' ')
  expect(edit().getAttribute('aria-disabled')).toBe('true')
  expect(screen.getByRole('button', { name: 'Delete Fidelity HSA' }).getAttribute('aria-disabled')).toBe('true')
  expect(screen.getByRole('button', { name: 'Retire Joint Checking' }).getAttribute('aria-disabled')).toBe('true')
  expect((screen.getByLabelText('Owner for Fidelity Brokerage') as HTMLSelectElement).disabled).toBe(false)

  press('Fidelity HSA', 'Escape')
  expect(live()).toBe('Cancelled. Fidelity HSA is back at position 1 of 2.')
  expect(edit().getAttribute('aria-disabled')).toBeNull()
})

it('says what the order is for above the roster, and how to change it in the card’s ⓘ (spec §8.1; manage tabs spec §1.5)', async () => {
  render(<AccountsCard people={[ME]} />)
  const table = await screen.findByRole('table', { name: 'Net-worth accounts' })

  const note = screen.getByText(
    'The Monthly update lists accounts in this order within each person and group — a spreadsheet column pasted there fills them in this order too.',
  )
  // The same words, now the roster's rules line…
  expect(note.className).toBe('drill-hint form-rules')
  // …above the roster, and still in the Accounts card, above the Portfolio accounts heading.
  expect(note.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  const labelsHeading = document.querySelector('.portfolio-accounts-heading') as HTMLElement
  expect(note.compareDocumentPosition(labelsHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /^About The net-worth roster/ }))
  expect(screen.getByRole('tooltip').textContent).toContain(
    'Drag a row by its grip to reorder accounts within their group; a parent brings its components with it.',
  )
})

// --- the list first, the form on demand in a dialog (2026-12-08 manage tabs spec §1.2, §3.4; 2026-12-09
// dialog surfaces spec #6, §3.3, §10.1) ---

it('opens the add form from the "+ New account" slot in a dialog, and Close hands the caret back, the draft kept (dialog surfaces spec #6)', async () => {
  render(<AccountsCard people={[ME]} />)
  const table = await screen.findByRole('table', { name: 'Net-worth accounts' })
  const form = accountForm()
  // Never unmounted: closed, the form waits in the dialog layer's hidden holder, its own `hidden` kept.
  expect(form.hidden).toBe(true)
  expect(parked(form)).toBe(true)
  expect(form.className).toBe('form-inset') // no inset fill in a dialog (D26)
  noDialog()
  // The roster first, then the slot: a dialog trigger.
  expectInDocumentOrder(table, slot())
  expect(slot().getAttribute('aria-haspopup')).toBe('dialog')

  fireEvent.click(slot())
  const dialog = dialogOf('New account')
  expect(dialog.classList.contains('dialog-m')).toBe(true)
  // The inset head's words, now the dialog's (the head itself is hidden in a dialog).
  expect(subtitleOf(dialog)).toBe('lands at the end of its group')
  expect(dialog.contains(form)).toBe(true)
  expect(form.hidden).toBe(false)
  // The slot stays where it stood (spec §3.3, "The slot").
  expect((slot().parentElement as HTMLElement).hidden).toBe(false)
  // The field an Edit focuses too: the form's first input.
  expect(document.activeElement).toBe(nameBox())
  // The rules line stays above the roster, in the page.
  expect(form.querySelector('.form-rules')).toBeNull()

  fireEvent.change(screen.getByLabelText('Owner'), { target: { value: '1' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close the new account form' }))
  noDialog()
  expect(form.hidden).toBe(true)
  expect(parked(form)).toBe(true)
  expect(document.activeElement).toBe(slot())
  // The draft stays as typed, and the slot says so.
  expect(slot().textContent).toBe('+ New account · draft kept')
  expect((screen.getByLabelText('Owner') as HTMLSelectElement).value).toBe('1')
})

it('keeps the five fields in their order in one grid, the component flag on a line of its own, and the validation’s selectors holding (manage tabs spec §3.4)', async () => {
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  openForm()
  const form = accountForm()

  const expected = ['Account name', 'Group', 'Owner', 'Parent account', 'Component of the parent'].map(
    (label) => screen.getByLabelText(label),
  )
  const controls = [...form.querySelectorAll('input, select')]
  expect(controls.length).toBe(expected.length)
  controls.forEach((control, index) => expect(control).toBe(expected[index]))
  // submit()'s three reveals: the first input, the parent's name, the one checkbox.
  expect(form.querySelector('input')).toBe(screen.getByLabelText('Account name'))
  expect(form.querySelector('select[name="parent_account_id"]')).toBe(screen.getByLabelText('Parent account'))
  expect(form.querySelectorAll('input[type="checkbox"]')).toHaveLength(1)
  // One group: every field a grid cell, the checkbox spanning the grid.
  const grid = form.querySelector('.form-fields') as HTMLElement
  expect([...grid.children].map((field) => field.className)).toEqual([
    'form-field',
    'form-field',
    'form-field',
    'form-field',
    'form-field form-field-wide accounts-check',
  ])
  // Today's buttons and status, in the foot.
  expect(
    form.querySelector('.form-inset-foot')?.contains(screen.getByRole('button', { name: 'Add account' })),
  ).toBe(true)
})

it('Escape and the dialog’s × put the add form away like Close, keeping the draft (dialog surfaces spec #6)', async () => {
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  openForm()
  fireEvent.change(nameBox(), { target: { value: 'Partner 401(k)' } })
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  noDialog()
  expect(accountForm().hidden).toBe(true)
  expect(document.activeElement).toBe(slot())
  expect(nameBox().value).toBe('Partner 401(k)')

  openForm()
  expect(nameBox().value).toBe('Partner 401(k)')
  fireEvent.click(within(dialogOf('New account')).getByRole('button', { name: 'Close' }))
  noDialog()
  expect(document.activeElement).toBe(slot())
  expect(nameBox().value).toBe('Partner 401(k)')
})

it('an Edit opens the dialog as "Edit account", naming the row; it has Cancel, not Close, and Escape, × and Cancel each fold it back to the row’s Edit (dialog surfaces spec #6)', async () => {
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  const edit = screen.getByRole('button', { name: 'Edit Fidelity HSA' })
  fireEvent.click(edit)
  const form = accountForm()
  const dialog = dialogOf('Edit account')
  expect(dialog.classList.contains('dialog-m')).toBe(true)
  expect(subtitleOf(dialog)).toBe('Fidelity HSA')
  expect(dialog.contains(form)).toBe(true)
  // An edit has Cancel; Close is add mode's.
  expect(screen.queryByRole('button', { name: 'Close the new account form', hidden: true })).toBeNull()
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeTruthy()
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  noDialog()
  expect(document.activeElement).toBe(edit)
  expect(form.hidden).toBe(true)

  fireEvent.click(edit)
  fireEvent.click(within(dialogOf('Edit account')).getByRole('button', { name: 'Close' }))
  noDialog()
  expect(document.activeElement).toBe(edit)

  fireEvent.click(edit)
  fireEvent.change(nameBox(), { target: { value: 'Fidelity HSA (renamed)' } })
  fireEvent.click(within(dialogOf('Edit account')).getByRole('button', { name: 'Cancel' }))
  noDialog()
  expect(document.activeElement).toBe(edit)
  // Nothing was sent, and the edit's values went with it: no add draft is left behind.
  expect(vi.mocked(updateAccount)).not.toHaveBeenCalled()
  expect(slot().textContent).toBe('+ New account')
})

it('while its dialog is open the roster under it is inert — no row’s Edit or Delete can be reached, so an edit and an add never share the form (dialog surfaces spec #6, §2.2)', async () => {
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  const edit = screen.getByRole('button', { name: 'Edit Joint Checking' })
  const remove = screen.getByRole('button', { name: 'Delete Joint Checking' })

  openForm()
  expect(edit.closest('[inert]')).not.toBeNull()
  expect(remove.closest('[inert]')).not.toBeNull()
  // The portfolio labels under it wait too: the whole page is behind the scrim.
  expect(screen.getByLabelText('Owner for Fidelity Brokerage').closest('[inert]')).not.toBeNull()
  // Under the scrim a row's Edit takes no caret.
  edit.focus()
  expect(document.activeElement).toBe(nameBox())
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  noDialog()
  expect(edit.closest('[inert]')).toBeNull()

  // Nor can the row under edit be deleted from under its own dialog.
  fireEvent.click(edit)
  expect(dialogOf('Edit account')).toBeTruthy()
  expect(remove.closest('[inert]')).not.toBeNull()
  remove.focus()
  expect(document.activeElement).toBe(nameBox())
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  noDialog()
  expect(remove.closest('[inert]')).toBeNull()
  expect(document.activeElement).toBe(edit)
})

it('shows an empty roster the slot under its note, never the form by itself (dialog surfaces spec D10)', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue([])
  render(<AccountsCard people={[ME]} />)
  const note = await screen.findByText('No accounts yet — add the first one below.')
  noDialog()
  const form = accountForm()
  expect(form.hidden).toBe(true)
  expect(parked(form)).toBe(true)
  expect((slot().parentElement as HTMLElement).hidden).toBe(false)
  expectInDocumentOrder(note, slot())
  // As today, the rules speak only about a roster that is there.
  expect(document.querySelector('#accounts .form-rules')).toBeNull()
  // The reader presses it.
  fireEvent.click(slot())
  expect(dialogOf('New account').contains(form)).toBe(true)
  expect(document.activeElement).toBe(nameBox())
})

it('closes after an add — the new row revealed, flashed and its Edit given the caret once the dialog has let the page go (dialog surfaces spec D15, §10.1)', async () => {
  const SAVINGS: AccountOut = { ...CHECKING, id: 12, name: 'Savings', slug: 'savings', sort_order: 3 }
  vi.mocked(createAccount).mockResolvedValue(SAVINGS)
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  openForm()
  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING, SAVINGS, HSA])
  fireEvent.change(nameBox(), { target: { value: 'Savings' } })
  fireEvent.click(within(dialogOf('New account')).getByRole('button', { name: 'Add account' }))

  // Under browser focus rules only a landing made once the page is live again can take the caret.
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Savings' })))
  noDialog()
  expect(row(12)?.hasAttribute('data-flash')).toBe(true)
  expect(parked(accountForm())).toBe(true)
  expect(nameBox().value).toBe('')
  expect(slot().textContent).toBe('+ New account')
})

// The caret and the eye wait for different things (2026-12-09 dialog polish spec §2.2, review C). The caret lands once,
// in the commit that closes the dialog layer — the provider's hand-back to the slot then finds it settled on the row.
// The row's reveal and flash wait on while the closed dialog's exit copy holds its "Added" beat and fades over the
// page. jsdom has no Element.animate, and without it the dialog layer keeps no copy: stubbed here.
it('an add moves the caret once, straight to the new row’s Edit as the dialog closes; the row flashes only once the exit copy has gone (dialog polish spec §2.2)', async () => {
  Object.defineProperty(HTMLElement.prototype, 'animate', { value: () => ({}), configurable: true, writable: true })
  const moves: Element[] = []
  const record = (event: FocusEvent) => { moves.push(event.target as Element) }
  try {
    const SAVINGS: AccountOut = { ...CHECKING, id: 12, name: 'Savings', slug: 'savings', sort_order: 3 }
    vi.mocked(createAccount).mockResolvedValue(SAVINGS)
    render(<AccountsCard people={[ME]} />)
    await screen.findByRole('table', { name: 'Net-worth accounts' })
    openForm()
    vi.mocked(fetchAccounts).mockResolvedValue([CHECKING, SAVINGS, HSA])
    fireEvent.change(nameBox(), { target: { value: 'Savings' } })
    document.addEventListener('focusin', record)
    fireEvent.click(within(dialogOf('New account')).getByRole('button', { name: 'Add account' }))
    await waitFor(noDialog)
    const edit = screen.getByRole('button', { name: 'Edit Savings' })
    expect(moves).toEqual([edit])
    expect(document.activeElement).toBe(edit)

    // The copy holds its beat over the page, then fades: the row waits under it, unflashed.
    const copy = document.querySelector<HTMLElement>('.dialog-layer > .dialog') as HTMLElement
    expect(copy).not.toBeNull()
    const layer = copy.parentElement as HTMLElement
    expect(layer.classList.contains('is-beating')).toBe(true)
    expect(row(12)?.hasAttribute('data-flash')).toBe(false)
    fireEvent.pointerDown(layer)
    expect(layer.classList.contains('is-leaving')).toBe(true)
    expect(row(12)?.hasAttribute('data-flash')).toBe(false)
    fireEvent.animationEnd(copy)
    expect(document.querySelector('.dialog-layer')).toBeNull()
    expect(row(12)?.hasAttribute('data-flash')).toBe(true)
    // The flash moved no caret.
    expect(moves).toEqual([edit])
  } finally {
    document.removeEventListener('focusin', record)
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
  }
})

it('a delete whose neighbour went too hands the caret to the slot while no dialog is open (manage tabs spec §1.2)', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING, HSA, TRAD])
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  expect(accountForm().hidden).toBe(true)
  // The HSA went in another tab meanwhile: the reload after the delete brings the checking account
  // alone, so the row beside the 401(k) is gone too, and the form's box is parked.
  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING])
  const remove = screen.getByRole('button', { name: 'Delete Fidelity Traditional 401(k)' })
  remove.focus()
  fireEvent.click(remove)
  await waitFor(() => expect(row(20)).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(slot()))
  expect(accountForm().hidden).toBe(true)
  noDialog()
})

it('deleting the last account hands the caret to the slot under the empty note; no dialog opens by itself (dialog surfaces spec D10)', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING])
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  expect(accountForm().hidden).toBe(true)
  vi.mocked(fetchAccounts).mockResolvedValue([])
  const remove = screen.getByRole('button', { name: 'Delete Joint Checking' })
  remove.focus()
  fireEvent.click(remove)
  await screen.findByText('No accounts yet — add the first one below.')
  await waitFor(() => expect(document.activeElement).toBe(slot()))
  noDialog()
  expect(accountForm().hidden).toBe(true)
})

it('after an edit’s save the dialog closes and the caret waits on the slot while the reload is on the wire, then lands on the saved row — never on <body> (dialog surfaces spec #6, §10.1)', async () => {
  const reload = deferred<AccountOut[]>()
  vi.mocked(fetchAccounts).mockResolvedValueOnce([CHECKING, HSA]).mockReturnValueOnce(reload.promise)
  vi.mocked(updateAccount).mockResolvedValue({ ...HSA, name: 'Fidelity HSA (renamed)' })
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  fireEvent.click(screen.getByRole('button', { name: 'Edit Fidelity HSA' }))
  const form = accountForm()
  fireEvent.change(nameBox(), { target: { value: 'Fidelity HSA (renamed)' } })
  const save = within(dialogOf('Edit account')).getByRole('button', { name: 'Save account' })
  save.focus()
  fireEvent.click(save)
  // The save has answered and ended the edit; its reload is still on the wire. The dialog has closed
  // and parked its form with the caret on its Save, and handed the caret to the slot.
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(form.hidden).toBe(true)
  expect(vi.mocked(fetchAccounts)).toHaveBeenCalledTimes(2)
  expect(document.activeElement).toBe(slot())

  await act(async () => {
    reload.resolve([CHECKING, { ...HSA, name: 'Fidelity HSA (renamed)' }])
  })
  // The page's own move still lands: the saved row's Edit, the row flashed.
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Fidelity HSA (renamed)' })),
  )
  expect(row(11)?.hasAttribute('data-flash')).toBe(true)
  expect(form.hidden).toBe(true)
})

it('holds Close, × and Escape while an add is on the wire, so its status is never put away unseen; once saved the dialog has closed and the new row holds the caret (dialog surfaces spec #6, D15)', async () => {
  const SAVINGS: AccountOut = { ...CHECKING, id: 12, name: 'Savings', slug: 'savings', sort_order: 3 }
  const create = deferred<AccountOut>()
  vi.mocked(createAccount).mockReturnValue(create.promise)
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  openForm()
  const dialog = dialogOf('New account')
  const close = () => within(dialog).getByRole('button', { name: 'Close the new account form' }) as HTMLButtonElement
  fireEvent.change(nameBox(), { target: { value: 'Savings' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add account' }))

  // The add is on the wire (the submit ran, not swallowed): Close and the dialog's × show but go quiet
  // the house way — BusyButton's aria-disabled, never natively disabled — so a press is swallowed; and
  // Escape in the box does nothing — the caret stays where it was.
  expect(vi.mocked(createAccount)).toHaveBeenCalledTimes(1)
  expect(close().getAttribute('aria-disabled')).toBe('true')
  expect(close().disabled).toBe(false)
  fireEvent.click(close())
  const x = within(dialog).getByRole('button', { name: 'Close' })
  expect(x.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(x)
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  expect(dialogOf('New account')).toBe(dialog)
  expect(accountForm().hidden).toBe(false)
  expect(document.activeElement).toBe(nameBox())

  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING, SAVINGS, HSA])
  await act(async () => {
    create.resolve(SAVINGS)
  })
  // Saved and reloaded: the dialog let go (D15), and the new row's Edit holds the caret.
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Savings' })))
  expect(accountForm().hidden).toBe(true)
})

it('holds an edit’s Cancel, × and Escape while its save is on the wire, so its refusal never lands in a closed form (dialog surfaces spec #6)', async () => {
  const RENAMED: AccountOut = { ...HSA, name: 'Fidelity HSA (renamed)' }
  const update = deferred<AccountOut>()
  vi.mocked(updateAccount).mockReturnValue(update.promise)
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  fireEvent.click(screen.getByRole('button', { name: 'Edit Fidelity HSA' }))
  const form = accountForm()
  const dialog = dialogOf('Edit account')
  const cancel = () => within(form).getByRole('button', { name: 'Cancel' }) as HTMLButtonElement
  fireEvent.change(nameBox(), { target: { value: 'Fidelity HSA (renamed)' } })
  const save = within(dialog).getByRole('button', { name: 'Save account' })
  save.focus()
  fireEvent.click(save)

  // The save is on the wire (the submit ran, not swallowed): Escape in the box does nothing, and Cancel
  // and the dialog's × go quiet the house way — BusyButton's aria-disabled, never natively disabled —
  // their presses swallowed. The dialog stays open, still editing the row, the draft as typed.
  expect(vi.mocked(updateAccount)).toHaveBeenCalledWith(11, expect.objectContaining({ name: 'Fidelity HSA (renamed)' }))
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  expect(dialogOf('Edit account')).toBe(dialog)
  expect(nameBox().value).toBe('Fidelity HSA (renamed)')
  const x = within(dialog).getByRole('button', { name: 'Close' })
  expect(x.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(x)
  expect(cancel().getAttribute('aria-disabled')).toBe('true')
  expect(cancel().disabled).toBe(false)
  fireEvent.click(cancel())
  expect(dialogOf('Edit account')).toBe(dialog)
  expect(form.hidden).toBe(false)
  expect(document.activeElement).toBe(save)

  // The save lands: the edit ends as today — the dialog closes and the saved row's Edit takes the caret.
  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING, RENAMED])
  await act(async () => {
    update.resolve(RENAMED)
  })
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Fidelity HSA (renamed)' })),
  )
  noDialog()
  expect(form.hidden).toBe(true)

  // A fresh edit's Cancel and Escape answer again.
  const editChecking = screen.getByRole('button', { name: 'Edit Joint Checking' })
  fireEvent.click(editChecking)
  expect(cancel().getAttribute('aria-disabled')).toBeNull()
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  noDialog()
  expect(document.activeElement).toBe(editChecking)
  const editRenamed = screen.getByRole('button', { name: 'Edit Fidelity HSA (renamed)' })
  fireEvent.click(editRenamed)
  fireEvent.click(cancel())
  noDialog()
  expect(form.hidden).toBe(true)
  expect(document.activeElement).toBe(editRenamed)
})

it('a refused edit stays in its dialog with the server’s sentence in the foot, and Cancel and Escape answer again (dialog surfaces spec #6)', async () => {
  const update = deferred<AccountOut>()
  vi.mocked(updateAccount).mockReturnValue(update.promise)
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  const edit = screen.getByRole('button', { name: 'Edit Fidelity HSA' })
  fireEvent.click(edit)
  const form = accountForm()
  const dialog = dialogOf('Edit account')
  const cancel = () => within(form).getByRole('button', { name: 'Cancel' }) as HTMLButtonElement
  fireEvent.change(nameBox(), { target: { value: 'Joint Checking' } })
  const save = within(dialog).getByRole('button', { name: 'Save account' })
  save.focus()
  fireEvent.click(save)
  expect(cancel().getAttribute('aria-disabled')).toBe('true')

  await act(async () => {
    update.reject(new ApiError("account 'joint-checking' already exists", 409))
  })
  // Refused: the edit is still open on its row, the draft as typed, and the server's own sentence
  // stands in the form's foot — in the dialog it answers, still open.
  const refusal = await within(dialog).findByRole('alert')
  expect(refusal.textContent).toBe("account 'joint-checking' already exists")
  expect(form.querySelector('.form-inset-foot')?.contains(refusal)).toBe(true)
  expect(dialogOf('Edit account')).toBe(dialog)
  expect(form.hidden).toBe(false)
  expect(nameBox().value).toBe('Joint Checking')
  // The hold ended with the save: Cancel is offered again, and Escape cancels — back to the row — once
  // Discard answers: the typed name is unsaved, so Escape asks first (2026-12-09 dialog polish D35).
  expect(cancel().getAttribute('aria-disabled')).toBeNull()
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  expect(screen.getByRole('alertdialog', { name: 'Discard your changes?' })).toBeTruthy()
  expect(dialogOf('Edit account')).toBe(dialog)
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
  await act(async () => {})
  noDialog()
  expect(form.hidden).toBe(true)
  expect(document.activeElement).toBe(edit)
})

it('a delete on the wire leaves the add dialog’s Close and × alone — the hold is the form’s own save, not the card’s requests (dialog surfaces spec #6)', async () => {
  const removal = deferred<{ batchId: string | null }>()
  vi.mocked(deleteAccount).mockReturnValue(removal.promise)
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  // The roster is live until a dialog opens: the delete first, then the slot.
  fireEvent.click(screen.getByRole('button', { name: 'Delete Fidelity HSA' }))

  // The delete is on the wire and the card is busy — the rows' controls wait for it…
  expect(vi.mocked(deleteAccount)).toHaveBeenCalledWith(11)
  expect(screen.getByRole('button', { name: 'Delete Joint Checking' }).getAttribute('aria-disabled')).toBe('true')
  // …but it writes nothing to the form, so the add dialog's Close and × are not held, and Close puts
  // it away.
  openForm()
  const dialog = dialogOf('New account')
  const close = within(dialog).getByRole('button', { name: 'Close the new account form' })
  expect(close.getAttribute('aria-disabled')).toBeNull()
  expect(within(dialog).getByRole('button', { name: 'Close' }).getAttribute('aria-disabled')).toBeNull()
  fireEvent.click(close)
  noDialog()
  expect(accountForm().hidden).toBe(true)

  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING])
  await act(async () => {
    removal.resolve({ batchId: null })
  })
  await waitFor(() => expect(row(11)).toBeNull())
})

it('an Undo pressed on a toast while the add dialog is open lands on its row only once the dialog has let the page go (dialog surfaces spec §10.1)', async () => {
  vi.mocked(updateAccountLogged).mockResolvedValue({ data: { ...HSA, is_active: false }, batchId: 'retire-batch' })
  render(<ToastProvider><AccountsCard people={[ME]} /></ToastProvider>)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING, { ...HSA, is_active: false }])
  fireEvent.click(screen.getByRole('button', { name: 'Retire Fidelity HSA' }))
  const undo = await screen.findByRole('button', { name: 'Undo' })
  await screen.findByRole('button', { name: 'Restore Fidelity HSA' })

  // The reader opens the add dialog, then presses the toast's Undo — the toasts stand over the dialog.
  openForm()
  fireEvent.change(nameBox(), { target: { value: 'Savings' } })
  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING, HSA])
  fireEvent.click(undo)
  await waitFor(() => expect(vi.mocked(undoBatch)).toHaveBeenCalledWith('retire-batch'))
  await screen.findByText('Restored Fidelity HSA')
  await screen.findByRole('button', { name: 'Retire Fidelity HSA' })
  // Restored under the dialog: the page is inert, so the landing waits — no flash behind the scrim, and
  // the caret stays in the dialog with the draft.
  expect(dialogOf('New account')).toBeTruthy()
  expect(row(11)?.hasAttribute('data-flash')).toBe(false)
  expect(document.activeElement).toBe(nameBox())

  // The dialog lets go: the restored row is revealed, flashed and its Edit takes the caret.
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  noDialog()
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Fidelity HSA' })))
  expect(row(11)?.hasAttribute('data-flash')).toBe(true)
  expect(nameBox().value).toBe('Savings')
})
