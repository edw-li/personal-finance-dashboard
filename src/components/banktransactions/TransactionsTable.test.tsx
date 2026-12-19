import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BankTransaction, BankTransactionsPage, TransactionState } from '../../api/bankTransactions'
import { ApiError } from '../../api/client'
import { resetServerTodayForTests, setServerToday } from '../../utils/productToday'
import { ConfirmProvider } from '../feedback/confirm'
import { byHand, CATEGORIES, PEOPLE, page, payDeposit, txn, unplaced } from './fixtures.testing'
import TransactionsTable, { PAGE_SIZE, SEARCH_DEBOUNCE_MS } from './TransactionsTable'

vi.mock('../../api/bankTransactions', () => ({
  fetchBankTransactions: vi.fn(),
  placeBankTransaction: vi.fn(),
  addBankTransaction: vi.fn(),
  editBankTransaction: vi.fn(),
  removeBankTransaction: vi.fn(),
}))
import {
  addBankTransaction,
  editBankTransaction,
  fetchBankTransactions,
  placeBankTransaction,
  removeBankTransaction,
} from '../../api/bankTransactions'

// The one transactions list (spec §11.4, §12): its reads, its filters, its select and the rule offer,
// hand-added rows, paging. Invented merchants and figures only.

beforeEach(() => setServerToday('2026-12-17'))
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  resetServerTodayForTests()
})

interface HostProps {
  month?: string
  state?: TransactionState
  categoryId?: number | null
  takeHome?: boolean
  people?: typeof PEOPLE
  onChanged?: () => void
  onLoaded?: (page: BankTransactionsPage) => void
}

function Host({ month = '2026-11-01', state: initialState = 'all', categoryId: initialCategory = null, takeHome: initialTakeHome = false, people = PEOPLE, onChanged, onLoaded }: HostProps) {
  const [state, setState] = useState<TransactionState>(initialState)
  const [categoryId, setCategoryId] = useState<number | null>(initialCategory)
  const [takeHome, setTakeHome] = useState(initialTakeHome)
  return (
    <ConfirmProvider>
      <TransactionsTable
        month={month}
        categories={CATEGORIES}
        people={people}
        state={state}
        onState={setState}
        categoryId={categoryId}
        onCategoryId={setCategoryId}
        takeHome={takeHome}
        onTakeHome={setTakeHome}
        onChanged={onChanged}
        onLoaded={onLoaded}
      />
    </ConfirmProvider>
  )
}

const fetched = vi.mocked(fetchBankTransactions)
const placed = vi.mocked(placeBankTransaction)
const lastQuery = () => fetched.mock.calls.at(-1)?.[0]

function answer(...pages: BankTransactionsPage[]) {
  for (const p of pages) fetched.mockResolvedValueOnce(p)
}

/** Every later read answers with this page. */
function answerAlways(p: BankTransactionsPage) {
  fetched.mockResolvedValue(p)
}

type Placed = { transaction: BankTransaction; also_placed: number }

/** A promise the test settles when it chooses. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  let reject: (reason: unknown) => void = () => {}
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** Lets every answer already given land. */
const settle = () => act(async () => {})

const rowOf = (name: string) => screen.getByText(name, { selector: '.txn-name' }).closest('tr') as HTMLElement
const selectFor = (name: string) => within(rowOf(name)).getByRole('combobox') as HTMLSelectElement

describe('reading the month', () => {
  it('asks for the month’s first 200 and shows each row calm and complete', async () => {
    const onLoaded = vi.fn()
    const first = page([txn(), payDeposit(), unplaced()])
    answerAlways(first)
    render(<Host onLoaded={onLoaded} />)
    await screen.findByText('Example Market')
    expect(fetched).toHaveBeenCalledWith({ month: '2026-11-01', state: 'all', limit: PAGE_SIZE, offset: 0 })
    expect(onLoaded).toHaveBeenCalledWith(first)
    const market = rowOf('Example Market')
    expect(within(market).getByText('Nov 28')).toBeTruthy()
    expect(within(market).getByText('Example Bank · Everyday Checking ··1234 · Food and drink · Groceries')).toBeTruthy()
    expect(within(market).getByText('Plaid calls it Groceries (suggested match)')).toBeTruthy()
    expect(within(market).getByRole('cell', { name: '$54.10' }).classList.contains('num')).toBe(true)
    // Money in: a plus, and "in" for a screen reader.
    const pay = rowOf('Example Corp Payroll')
    expect(within(pay).getByRole('cell', { name: '+$2,600.00 in' })).toBeTruthy()
    // What needs the reader says so in words, in the attention tone.
    const needs = within(rowOf('Example Hardware')).getByText('Needs a category')
    expect(needs.classList.contains('txn-how-attention')).toBe(true)
    expect(rowOf('Example Hardware').classList.contains('txn-row-needs')).toBe(true)
    expect(selectFor('Example Hardware').value).toBe('')
  })

  it('lets a screen reader read the date the phone layout shows beside the account', async () => {
    answerAlways(page([txn()]))
    render(<Host />)
    await screen.findByText('Example Market')
    const inline = rowOf('Example Market').querySelector('.txn-date-inline') as HTMLElement
    expect(inline.textContent).toBe('Nov 28 · ')
    expect(inline.hasAttribute('aria-hidden')).toBe(false)
  })

  it('names each select for its transaction and offers the house list', async () => {
    answerAlways(page([txn()]))
    render(<Host />)
    const select = await screen.findByRole('combobox', { name: 'Where it goes: Example Market, Nov 28, $54.10' })
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Groceries', 'Dining', 'Bills', 'Take-home pay · Alex', 'Take-home pay · Sam', 'Not counted',
    ])
    expect((select as HTMLSelectElement).value).toBe('category:4')
  })

  it('offers one Take-home pay in a household of one', async () => {
    answerAlways(page([payDeposit()]))
    render(<Host people={[PEOPLE[0]]} />)
    const select = await screen.findByRole('combobox')
    expect((select as HTMLSelectElement).value).toBe('take_home')
    expect(within(select).getAllByRole('option').filter((o) => o.textContent?.startsWith('Take-home'))).toHaveLength(1)
  })

  it('shows a retired category a transaction is placed in as its value', async () => {
    answerAlways(page([txn({ placement: { target: 'category', category_id: 9, person_id: null, how: 'rule', rule_id: 1 } })]))
    render(<Host />)
    const select = (await screen.findByRole('combobox')) as HTMLSelectElement
    expect(select.value).toBe('category:9')
    expect(select.selectedOptions[0].textContent).toBe('Hobbies (retired)')
  })

  it('gives a transaction no decision can change words and no select', async () => {
    answerAlways(page([
      txn({ merchant: 'Example Savings Sweep', placement: { target: 'not_counted', category_id: null, person_id: null, how: 'account', rule_id: null } }),
      txn({ merchant: 'Example Cafe Abroad', currency: 'CAD', amount: '12.00', placement: { target: 'not_counted', category_id: null, person_id: null, how: 'currency', rule_id: null } }),
    ]))
    render(<Host />)
    await screen.findByText('Example Savings Sweep')
    expect(within(rowOf('Example Savings Sweep')).queryByRole('combobox')).toBeNull()
    expect(within(rowOf('Example Savings Sweep')).getByText('Its account is not counted')).toBeTruthy()
    expect(within(rowOf('Example Cafe Abroad')).queryByRole('combobox')).toBeNull()
    expect(within(rowOf('Example Cafe Abroad')).getByText('Not in US dollars')).toBeTruthy()
    expect(within(rowOf('Example Cafe Abroad')).getByRole('cell', { name: '12.00 CAD' })).toBeTruthy()
  })

  it('says an empty month by name, an empty filter plainly, and a failure with a retry', async () => {
    answer(page([], { total: 0, counts: { all: 0, unplaced: 0, not_counted: 0, counted: 0 } }))
    const { unmount } = render(<Host />)
    expect(await screen.findByText('No transactions in November.')).toBeTruthy()
    unmount()
    answer(page([], { total: 0 }))
    render(<Host state="unplaced" />)
    expect(await screen.findByText('Nothing here.')).toBeTruthy()
    cleanup()
    fetched.mockRejectedValueOnce(new ApiError('', 503))
    answer(page([txn()]))
    render(<Host />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain("Couldn't load the transactions — the server had a problem (HTTP 503)")
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Example Market')).toBeTruthy()
  })
})

describe('the filters', () => {
  it('labels the segmented filter with the server’s counts and maps To place to unplaced', async () => {
    answerAlways(page([txn()]))
    render(<Host />)
    await screen.findByText('Example Market')
    const group = screen.getByRole('group', { name: 'Show transactions' })
    expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['All 143', 'To place 4', 'Counted 118', 'Not counted 21'])
    // The accessible name keeps the count apart from the label.
    expect(within(group).getByRole('button', { name: 'To place 4' })).toBeTruthy()
    fireEvent.click(within(group).getByRole('button', { name: /^To place/ }))
    await waitFor(() => expect(lastQuery()).toMatchObject({ state: 'unplaced', offset: 0 }))
    expect(within(group).getByRole('button', { name: /^To place/ }).getAttribute('aria-pressed')).toBe('true')
  })

  it('debounces the search, sends it as q, and starts again from the first page', async () => {
    answerAlways(page([txn()]))
    render(<Host />)
    await screen.findByText('Example Market')
    const calls = fetched.mock.calls.length
    const box = screen.getByRole('searchbox', { name: 'Search transactions' })
    fireEvent.change(box, { target: { value: 'exa' } })
    fireEvent.change(box, { target: { value: 'example' } })
    // Nothing is asked while the reader is still typing.
    expect(fetched.mock.calls.length).toBe(calls)
    await waitFor(() => expect(fetched.mock.calls.length).toBe(calls + 1), { timeout: SEARCH_DEBOUNCE_MS + 1000 })
    expect(lastQuery()).toEqual({ month: '2026-11-01', state: 'all', q: 'example', limit: PAGE_SIZE, offset: 0 })
  })

  it('shows a removable category filter and drops category_id once it is removed', async () => {
    answerAlways(page([txn()]))
    render(<Host categoryId={4} />)
    await screen.findByText('Example Market')
    expect(lastQuery()).toMatchObject({ categoryId: 4 })
    fireEvent.click(screen.getByRole('button', { name: 'Remove the Groceries filter' }))
    await waitFor(() => expect(lastQuery()).not.toHaveProperty('categoryId'))
    expect(screen.queryByRole('button', { name: 'Remove the Groceries filter' })).toBeNull()
  })

  it('shows a removable take-home filter', async () => {
    answerAlways(page([payDeposit()]))
    render(<Host takeHome />)
    await screen.findByText('Example Corp Payroll')
    expect(lastQuery()).toMatchObject({ takeHome: true })
    fireEvent.click(screen.getByRole('button', { name: 'Remove the Take-home pay filter' }))
    await waitFor(() => expect(lastQuery()).not.toHaveProperty('takeHome'))
  })
})

describe('paging', () => {
  const many = (count: number, from = 0) =>
    Array.from({ length: count }, (_, i) => txn({ id: 50_000 + from + i, merchant: `Example Shop ${from + i + 1}` }))

  it('shows more by appending the next page, and hides Show more once everything is shown', async () => {
    answer(page(many(200), { total: 250 }), page(many(50, 200), { total: 250 }))
    render(<Host />)
    await screen.findByText('Example Shop 200')
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    await screen.findByText('Example Shop 250')
    expect(lastQuery()).toEqual({ month: '2026-11-01', state: 'all', limit: PAGE_SIZE, offset: 200 })
    expect(screen.getByText('Example Shop 1')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })

  it('starts again from the first page when the search changes', async () => {
    answer(page(many(200), { total: 250 }), page(many(50, 200), { total: 250 }))
    render(<Host />)
    await screen.findByText('Example Shop 200')
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    await screen.findByText('Example Shop 250')
    answer(page(many(3), { total: 3 }))
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search transactions' }), { target: { value: 'shop' } })
    await waitFor(() => expect(lastQuery()).toEqual({ month: '2026-11-01', state: 'all', q: 'shop', limit: PAGE_SIZE, offset: 0 }), { timeout: SEARCH_DEBOUNCE_MS + 1000 })
    await waitFor(() => expect(screen.queryByText('Example Shop 250')).toBeNull())
    expect(screen.getAllByRole('combobox')).toHaveLength(3)
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })

  it('keeps the reader’s place when a write lands while more pages are shown', async () => {
    const firstPage = many(200)
    const secondPage = many(50, 200)
    answer(page(firstPage, { total: 250 }), page(secondPage, { total: 250 }))
    render(<Host />)
    await screen.findByText('Example Shop 200')
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    await screen.findByText('Example Shop 250')
    const target = secondPage[10]
    placed.mockResolvedValue({ transaction: { ...target, decided: true }, also_placed: 0 })
    answer(page(firstPage, { total: 250 }), page(secondPage, { total: 250 }))
    const before = fetched.mock.calls.length
    fireEvent.change(selectFor('Example Shop 211'), { target: { value: 'category:5' } })
    await waitFor(() => expect(fetched.mock.calls.length).toBe(before + 2))
    expect(fetched.mock.calls.slice(before).map(([q]) => q?.offset)).toEqual([0, 200])
    expect(screen.getAllByRole('combobox')).toHaveLength(250)
    expect(screen.getByText('Example Shop 250')).toBeTruthy()
  })
})

describe('placing', () => {
  it('saves a choice on change, unremembered, and re-reads so the counts are the server’s', async () => {
    const onChanged = vi.fn()
    const row = txn()
    answerAlways(page([row]))
    placed.mockResolvedValue({
      transaction: { ...row, decided: true, placement: { target: 'category', category_id: 5, person_id: null, how: 'you', rule_id: null } },
      also_placed: 0,
    })
    render(<Host onChanged={onChanged} />)
    await screen.findByText('Example Market')
    const before = fetched.mock.calls.length
    fireEvent.change(selectFor('Example Market'), { target: { value: 'category:5' } })
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(placed).toHaveBeenCalledWith(row.id, { target: 'category', category_id: 5, person_id: null, remember: false })
    await waitFor(() => expect(fetched.mock.calls.length).toBe(before + 1))
  })

  it('puts the select back and says why under the row when the server refuses', async () => {
    const row = txn()
    answerAlways(page([row]))
    placed.mockRejectedValue(new ApiError('Its account is not counted.', 409, 'not_placeable'))
    const onChanged = vi.fn()
    render(<Host onChanged={onChanged} />)
    await screen.findByText('Example Market')
    fireEvent.change(selectFor('Example Market'), { target: { value: 'not_counted' } })
    expect(await screen.findByText('Its account is not counted.')).toBeTruthy()
    expect(selectFor('Example Market').value).toBe('category:4')
    expect(onChanged).not.toHaveBeenCalled()
    expect(screen.queryByText(/^Always put|^Never count/)).toBeNull()
  })

  it('keeps one save per row on the wire, the latest choice going next', async () => {
    const row = txn()
    answerAlways(page([row]))
    let release: (value: { transaction: BankTransaction; also_placed: number }) => void = () => {}
    placed.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    placed.mockResolvedValue({ transaction: { ...row, decided: true }, also_placed: 0 })
    render(<Host />)
    await screen.findByText('Example Market')
    fireEvent.change(selectFor('Example Market'), { target: { value: 'category:5' } })
    fireEvent.change(selectFor('Example Market'), { target: { value: 'category:6' } })
    fireEvent.change(selectFor('Example Market'), { target: { value: 'not_counted' } })
    expect(placed).toHaveBeenCalledTimes(1)
    expect(selectFor('Example Market').value).toBe('not_counted')
    await act(async () => release({ transaction: { ...row, decided: true }, also_placed: 0 }))
    await waitFor(() => expect(placed).toHaveBeenCalledTimes(2))
    expect(placed.mock.calls[1][1]).toEqual({ target: 'not_counted', category_id: null, person_id: null, remember: false })
  })

  it('offers Back to automatic only once decided, and sends a null target', async () => {
    const decided = txn({ decided: true, placement: { target: 'category', category_id: 5, person_id: null, how: 'you', rule_id: null } })
    answerAlways(page([decided, payDeposit()]))
    placed.mockResolvedValue({ transaction: { ...decided, decided: false }, also_placed: 0 })
    render(<Host />)
    await screen.findByText('Example Market')
    expect(within(selectFor('Example Corp Payroll')).queryByRole('option', { name: 'Back to automatic' })).toBeNull()
    expect(within(selectFor('Example Market')).getByRole('option', { name: 'Back to automatic' })).toBeTruthy()
    fireEvent.change(selectFor('Example Market'), { target: { value: 'automatic' } })
    await waitFor(() => expect(placed).toHaveBeenCalledWith(decided.id, { target: null, category_id: null, person_id: null, remember: false }))
    // Clearing a choice offers no rule.
    await waitFor(() => expect(fetched.mock.calls.length).toBeGreaterThan(1))
    expect(screen.queryByText(/^Always|^Never/)).toBeNull()
  })
})

describe('undo a one-off correction', () => {
  it.each([false, true])('restores the prior decision or automatic placement (previously decided %s)', async decided => {
    const before = txn({ decided, placement: { target: 'category', category_id: 4, person_id: null, how: decided ? 'you' : 'list', rule_id: null } })
    const after = txn({ id: before.id, decided: true, placement: { target: 'category', category_id: 5, person_id: null, how: 'you', rule_id: null } })
    answer(page([before]), page([after]), page([before]))
    placed.mockResolvedValueOnce({ transaction: after, also_placed: 0 }).mockResolvedValueOnce({ transaction: before, also_placed: 0 })
    render(<Host />)
    await screen.findByText('Example Market')
    fireEvent.change(selectFor('Example Market'), { target: { value: 'category:5' } })
    fireEvent.click(await screen.findByRole('button', { name: /Undo change to Example Market/ }))
    await screen.findByText('Change undone.')
    expect(placed).toHaveBeenCalledTimes(2)
    expect(placed).toHaveBeenLastCalledWith(before.id, {
      target: decided ? 'category' : null, category_id: decided ? 4 : null, person_id: null, remember: false,
    })
  })
})

describe('the rule offer', () => {
  async function placeAndSee(row: BankTransaction, value: string, answerTxn: BankTransaction) {
    answerAlways(page([row]))
    placed.mockResolvedValueOnce({ transaction: answerTxn, also_placed: 0 })
    render(<Host />)
    await screen.findByText(row.merchant!)
    fireEvent.change(selectFor(row.merchant!), { target: { value } })
  }

  it('asks to always put a merchant in the category just chosen, and says how many others moved', async () => {
    const row = txn()
    const after = { ...row, decided: true, placement: { target: 'category' as const, category_id: 5, person_id: null, how: 'you' as const, rule_id: null } }
    await placeAndSee(row, 'category:5', after)
    const offer = await screen.findByText('Always put Example Market in Dining?')
    placed.mockResolvedValueOnce({ transaction: after, also_placed: 6 })
    fireEvent.click(within(offer.closest('tr') as HTMLElement).getByRole('button', { name: 'Always' }))
    expect(await screen.findByText('Moved 6 other Example Market transactions.')).toBeTruthy()
    expect(placed).toHaveBeenLastCalledWith(row.id, { target: 'category', category_id: 5, person_id: null, remember: true })
    expect(screen.queryByText('Always put Example Market in Dining?')).toBeNull()
  })

  it('asks to always count pay for its person, and says the rule was saved when nothing else moved', async () => {
    const row = payDeposit()
    const after = { ...row, decided: true, placement: { target: 'take_home' as const, category_id: null, person_id: 2, how: 'you' as const, rule_id: null } }
    await placeAndSee(row, 'take_home:2', after)
    await screen.findByText('Always count Example Corp Payroll as take-home pay for Sam?')
    placed.mockResolvedValueOnce({ transaction: after, also_placed: 0 })
    fireEvent.click(screen.getByRole('button', { name: 'Always' }))
    expect(await screen.findByText('Saved the rule.')).toBeTruthy()
  })

  it('announces the offer, and names the question the Always button answers', async () => {
    const row = txn()
    const after = { ...row, decided: true, placement: { target: 'category' as const, category_id: 5, person_id: null, how: 'you' as const, rule_id: null } }
    await placeAndSee(row, 'category:5', after)
    const question = await screen.findByText('Always put Example Market in Dining?')
    const always = within(question.closest('tr') as HTMLElement).getByRole('button', { name: 'Always' })
    expect(question.id).not.toBe('')
    expect(always.getAttribute('aria-describedby')).toBe(question.id)
    expect(question.closest('[role="status"]')).toBeTruthy()
  })

  it('holds a new choice for the row until its Always has answered', async () => {
    const row = txn()
    const after = { ...row, decided: true, placement: { target: 'category' as const, category_id: 5, person_id: null, how: 'you' as const, rule_id: null } }
    await placeAndSee(row, 'category:5', after)
    await screen.findByText('Always put Example Market in Dining?')
    let release: (value: Placed) => void = () => {}
    placed.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    fireEvent.click(screen.getByRole('button', { name: 'Always' }))
    expect(placed).toHaveBeenCalledTimes(2)
    const billed = { ...after, placement: { ...after.placement, category_id: 6 } }
    placed.mockResolvedValueOnce({ transaction: billed, also_placed: 0 })
    fireEvent.change(selectFor('Example Market'), { target: { value: 'category:6' } })
    // Two saves for one row never cross: the choice waits for the rule.
    expect(placed).toHaveBeenCalledTimes(2)
    expect(selectFor('Example Market').value).toBe('category:6')
    answerAlways(page([billed]))
    await act(async () => release({ transaction: after, also_placed: 2 }))
    await waitFor(() => expect(placed).toHaveBeenCalledTimes(3))
    expect(placed.mock.calls[2]).toEqual([row.id, { target: 'category', category_id: 6, person_id: null, remember: false }])
    await waitFor(() => expect(selectFor('Example Market').value).toBe('category:6'))
  })

  it('keeps the offer and says why when the rule is refused', async () => {
    const row = txn()
    const after = { ...row, decided: true, placement: { target: 'category' as const, category_id: 5, person_id: null, how: 'you' as const, rule_id: null } }
    await placeAndSee(row, 'category:5', after)
    await screen.findByText('Always put Example Market in Dining?')
    placed.mockRejectedValueOnce(new ApiError('This transaction offers no rule.', 422, 'nothing_to_remember'))
    fireEvent.click(screen.getByRole('button', { name: 'Always' }))
    expect((await screen.findByRole('alert')).textContent).toBe('This transaction offers no rule.')
    expect(screen.getByText('Always put Example Market in Dining?')).toBeTruthy()
  })

  it('asks never to count a merchant left out', async () => {
    const row = unplaced()
    const after = { ...row, decided: true, placement: { target: 'not_counted' as const, category_id: null, person_id: null, how: 'you' as const, rule_id: null } }
    await placeAndSee(row, 'not_counted', after)
    expect(await screen.findByText('Never count Example Hardware?')).toBeTruthy()
  })

  it('goes once the row changes again, and is never offered by a transaction with no rule to make', async () => {
    const row = txn()
    const after = { ...row, decided: true, placement: { target: 'category' as const, category_id: 5, person_id: null, how: 'you' as const, rule_id: null } }
    await placeAndSee(row, 'category:5', after)
    await screen.findByText('Always put Example Market in Dining?')
    let release: (value: { transaction: BankTransaction; also_placed: number }) => void = () => {}
    placed.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    fireEvent.change(selectFor('Example Market'), { target: { value: 'category:6' } })
    expect(screen.queryByText('Always put Example Market in Dining?')).toBeNull()
    await act(async () => release({ transaction: { ...after, placement: { ...after.placement, category_id: 6 } }, also_placed: 0 }))
    expect(await screen.findByText('Always put Example Market in Bills?')).toBeTruthy()
    cleanup()
    const plain = txn({ merchant: 'Example Kiosk', rule_offer: null })
    answerAlways(page([plain]))
    placed.mockResolvedValueOnce({ transaction: { ...plain, decided: true }, also_placed: 0 })
    render(<Host />)
    await screen.findByText('Example Kiosk')
    fireEvent.change(selectFor('Example Kiosk'), { target: { value: 'category:5' } })
    await waitFor(() => expect(placed).toHaveBeenLastCalledWith(plain.id, expect.objectContaining({ remember: false })))
    await waitFor(() => expect(screen.queryByText(/^Always|^Never/)).toBeNull())
  })

  it('keeps a row just placed in view, offer and all, when the filter no longer lists it', async () => {
    const row = unplaced()
    const after = { ...row, decided: true, placement: { target: 'category' as const, category_id: 6, person_id: null, how: 'you' as const, rule_id: null } }
    answer(page([row], { total: 1 }), page([], { total: 0, counts: { all: 143, unplaced: 3, not_counted: 21, counted: 119 } }))
    placed.mockResolvedValueOnce({ transaction: after, also_placed: 0 })
    render(<Host state="unplaced" />)
    await screen.findByText('Example Hardware')
    fireEvent.change(selectFor('Example Hardware'), { target: { value: 'category:6' } })
    await waitFor(() => expect(screen.getByRole('button', { name: /^To place/ }).textContent).toBe('To place 3'))
    expect(screen.getByText('Always put Example Hardware in Bills?')).toBeTruthy()
    expect(selectFor('Example Hardware').value).toBe('category:6')
    expect(screen.queryByText('Nothing here.')).toBeNull()
  })
})

describe('transactions added by hand', () => {
  it('say so where the account would be and carry Edit and Remove; feed rows have no kebab', async () => {
    answerAlways(page([txn(), byHand()]))
    render(<Host />)
    await screen.findByText('Example Market')
    const hand = rowOf('Cash at the farmers market')
    expect(within(hand).getByText('Added by hand')).toBeTruthy()
    expect(within(hand).getByRole('button', { name: 'More actions for Cash at the farmers market, Nov 12' })).toBeTruthy()
    expect(within(hand).getByRole('button', { name: 'Edit Cash at the farmers market, Nov 12' })).toBeTruthy()
    expect(within(hand).getByRole('button', { name: 'Remove Cash at the farmers market, Nov 12' })).toBeTruthy()
    expect(within(rowOf('Example Market')).queryByRole('button', { name: /More actions/ })).toBeNull()
  })

  it('keeps both actions in the kebab, so the pinned column is the kebab alone and leaves the amounts in view on a phone', async () => {
    answerAlways(page([txn(), byHand()]))
    render(<Host />)
    await screen.findByText('Example Market')
    const hand = rowOf('Cash at the farmers market')
    const menu = hand.querySelector('.row-action-menu') as HTMLElement
    expect(within(menu).getByRole('button', { name: 'Edit Cash at the farmers market, Nov 12' })).toBeTruthy()
    expect(within(menu).getByRole('button', { name: 'Remove Cash at the farmers market, Nov 12' })).toBeTruthy()
    // No action sits beside the kebab: a primary's space is reserved in every row of the pinned column.
    expect(hand.querySelector('.row-action-primary')).toBeNull()
  })

  it('removes one after the house confirm, and re-reads', async () => {
    const hand = byHand()
    const onChanged = vi.fn()
    answer(page([txn(), hand]), page([txn()]))
    vi.mocked(removeBankTransaction).mockResolvedValue(undefined)
    render(<Host onChanged={onChanged} />)
    await screen.findByText('Cash at the farmers market')
    fireEvent.click(screen.getByRole('button', { name: 'Remove Cash at the farmers market, Nov 12' }))
    expect(removeBankTransaction).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove transaction' }))
    await waitFor(() => expect(removeBankTransaction).toHaveBeenCalledWith(hand.id))
    await waitFor(() => expect(screen.queryByText('Cash at the farmers market')).toBeNull())
    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  it('saves an edit through the row’s own id and re-reads', async () => {
    const hand = byHand()
    const onChanged = vi.fn()
    answerAlways(page([hand]))
    vi.mocked(editBankTransaction).mockResolvedValue({ ...hand, description: 'Cash for the bake sale' })
    render(<Host onChanged={onChanged} />)
    await screen.findByText('Cash at the farmers market')
    const before = fetched.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Edit Cash at the farmers market, Nov 12' }))
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Cash for the bake sale' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save transaction' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(vi.mocked(editBankTransaction).mock.calls[0][0]).toBe(hand.id)
    await waitFor(() => expect(fetched.mock.calls.length).toBe(before + 1))
  })

  it('asks beside the row’s kebab and hands the caret back to it when the question is turned down', async () => {
    answerAlways(page([byHand()]))
    render(<Host />)
    await screen.findByText('Cash at the farmers market')
    const remove = screen.getByRole('button', { name: 'Remove Cash at the farmers market, Nov 12' })
    const kebab = remove.closest('.row-actions-group')?.querySelector<HTMLElement>('[data-row-more]') as HTMLElement
    expect(kebab).toBeTruthy()
    kebab.getBoundingClientRect = () =>
      ({ top: 300, bottom: 328, left: 500, right: 528, width: 28, height: 28, x: 500, y: 300, toJSON: () => ({}) }) as DOMRect
    fireEvent.click(remove)
    await screen.findByText('Remove this transaction?')
    // Placed by the kebab the reader can see (6px below it, right edges aligned), not by the hidden menu item.
    const popover = screen.getByRole('alertdialog')
    expect(popover.style.top).toBe('334px')
    expect(popover.style.left).toBe('528px')
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByText('Remove this transaction?')).toBeNull())
    expect(document.activeElement).toBe(kebab)
    expect(removeBankTransaction).not.toHaveBeenCalled()
    fireEvent.click(remove)
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByText('Remove this transaction?')).toBeNull())
    expect(document.activeElement).toBe(kebab)
  })

  it('says why under the row when a removal is refused, and keeps the row', async () => {
    const hand = byHand()
    answerAlways(page([hand]))
    vi.mocked(removeBankTransaction).mockRejectedValue(new ApiError('This transaction came from your bank.', 409, 'not_yours'))
    const onChanged = vi.fn()
    render(<Host onChanged={onChanged} />)
    await screen.findByText('Cash at the farmers market')
    fireEvent.click(screen.getByRole('button', { name: 'Remove Cash at the farmers market, Nov 12' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove transaction' }))
    expect((await screen.findByRole('alert')).textContent).toBe('This transaction came from your bank.')
    expect(screen.getByText('Cash at the farmers market')).toBeTruthy()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('opens Edit on the row and Add from the toolbar, each write re-reading the list', async () => {
    const hand = byHand()
    const onChanged = vi.fn()
    answerAlways(page([hand]))
    render(<Host onChanged={onChanged} />)
    await screen.findByText('Cash at the farmers market')
    fireEvent.click(screen.getByRole('button', { name: 'Edit Cash at the farmers market, Nov 12' }))
    expect((screen.getByLabelText('Description') as HTMLInputElement).value).toBe('Cash at the farmers market')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Edit transaction' })).toBeNull())
    const added = byHand({ description: 'Cash for the school fair', spent_on: '2026-11-20' })
    vi.mocked(addBankTransaction).mockResolvedValue(added)
    const before = fetched.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Add a transaction' }))
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-11-20' } })
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Cash for the school fair' } })
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '12' } })
    fireEvent.change(screen.getByLabelText('Where it goes'), { target: { value: 'category:6' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add transaction' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(fetched.mock.calls.length).toBe(before + 1))
    expect(await screen.findByText('Cash for the school fair')).toBeTruthy()
  })
})

describe('a write that answers after the list moved on', () => {
  const placedIn = (row: BankTransaction, categoryId: number): BankTransaction => ({
    ...row,
    decided: true,
    placement: { target: 'category', category_id: categoryId, person_id: null, how: 'you', rule_id: null },
  })
  const fewer = { all: 143, unplaced: 3, not_counted: 21, counted: 119 }

  it('re-reads the tab now shown, not the one the placement was made on', async () => {
    const row = txn()
    const hardware = unplaced()
    fetched.mockImplementation(async (query) =>
      query?.state === 'unplaced' ? page([hardware], { counts: fewer }) : page([row]),
    )
    const pending = deferred<Placed>()
    placed.mockImplementationOnce(() => pending.promise)
    render(<Host />)
    await screen.findByText('Example Market')
    fireEvent.change(selectFor('Example Market'), { target: { value: 'category:5' } })
    fireEvent.click(screen.getByRole('button', { name: /^To place/ }))
    await screen.findByText('Example Hardware')
    const before = fetched.mock.calls.length
    await act(async () => pending.resolve({ transaction: placedIn(row, 5), also_placed: 0 }))
    await waitFor(() => expect(fetched.mock.calls.length).toBe(before + 1))
    expect(lastQuery()).toMatchObject({ state: 'unplaced' })
    await settle()
    // The list and the counts are the To place tab's; the row placed on All is not carried over.
    expect(screen.queryByText('Example Market')).toBeNull()
    expect(screen.queryByText(/^Always put/)).toBeNull()
    expect(screen.getByRole('button', { name: /^To place/ }).textContent).toBe('To place 3')
  })

  it('reads the new tab again when the placement answers before the new tab’s first read', async () => {
    const row = txn()
    const hardware = unplaced()
    const firstRead = deferred<BankTransactionsPage>()
    let unplacedReads = 0
    fetched.mockImplementation((query) => {
      if (query?.state !== 'unplaced') return Promise.resolve(page([row]))
      unplacedReads += 1
      return unplacedReads === 1 ? firstRead.promise : Promise.resolve(page([hardware], { counts: fewer }))
    })
    const pending = deferred<Placed>()
    placed.mockImplementationOnce(() => pending.promise)
    render(<Host />)
    await screen.findByText('Example Market')
    fireEvent.change(selectFor('Example Market'), { target: { value: 'category:5' } })
    fireEvent.click(screen.getByRole('button', { name: /^To place/ }))
    await waitFor(() => expect(unplacedReads).toBe(1))
    await act(async () => pending.resolve({ transaction: placedIn(row, 5), also_placed: 0 }))
    // The first read was asked before the write landed: the tab is read again, from its first page.
    await waitFor(() => expect(unplacedReads).toBe(2))
    expect(lastQuery()).toMatchObject({ state: 'unplaced', offset: 0 })
    await screen.findByText('Example Hardware')
    // The older answer lands last and is ignored.
    await act(async () => firstRead.resolve(page([row, hardware])))
    expect(screen.queryByText('Example Market')).toBeNull()
    expect(screen.getByRole('button', { name: /^To place/ }).textContent).toBe('To place 3')
  })

  it('re-reads the search now typed, not the one the placement was made under', async () => {
    const row = txn()
    const diner = txn({ merchant: 'Example Diner' })
    fetched.mockImplementation(async (query) => (query?.q === 'diner' ? page([diner]) : page([row])))
    const pending = deferred<Placed>()
    placed.mockImplementationOnce(() => pending.promise)
    render(<Host />)
    await screen.findByText('Example Market')
    fireEvent.change(selectFor('Example Market'), { target: { value: 'category:5' } })
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search transactions' }), { target: { value: 'diner' } })
    await screen.findByText('Example Diner', {}, { timeout: SEARCH_DEBOUNCE_MS + 1000 })
    await waitFor(() => expect(screen.queryByText('Example Market')).toBeNull())
    const before = fetched.mock.calls.length
    await act(async () => pending.resolve({ transaction: placedIn(row, 5), also_placed: 0 }))
    await waitFor(() => expect(fetched.mock.calls.length).toBe(before + 1))
    expect(lastQuery()).toMatchObject({ q: 'diner' })
    await settle()
    expect(screen.queryByText('Example Market')).toBeNull()
    expect(screen.queryByText(/^Always put/)).toBeNull()
  })

  it('re-reads the month now shown, and leaves the earlier month’s row out of it', async () => {
    const row = txn()
    const october = txn({ merchant: 'Example Diner', spent_on: '2026-10-03', posted_on: '2026-10-04' })
    fetched.mockImplementation(async (query) =>
      query?.month === '2026-10-01' ? page([october], { month: '2026-10-01' }) : page([row]),
    )
    const pending = deferred<Placed>()
    placed.mockImplementationOnce(() => pending.promise)
    const { rerender } = render(<Host />)
    await screen.findByText('Example Market')
    fireEvent.change(selectFor('Example Market'), { target: { value: 'category:5' } })
    rerender(<Host month="2026-10-01" />)
    await screen.findByText('Example Diner')
    const before = fetched.mock.calls.length
    await act(async () => pending.resolve({ transaction: placedIn(row, 5), also_placed: 0 }))
    await waitFor(() => expect(fetched.mock.calls.length).toBe(before + 1))
    expect(lastQuery()).toMatchObject({ month: '2026-10-01' })
    await settle()
    expect(screen.queryByText('Example Market')).toBeNull()
    expect(screen.queryByText(/^Always put/)).toBeNull()
  })

  it('loses no rows when a placement answers while Show more is on the wire', async () => {
    const many = Array.from({ length: 250 }, (_, i) => txn({ id: 60_000 + i, merchant: `Example Stall ${i + 1}` }))
    const firstPage = page(many.slice(0, 200), { total: 250 })
    const secondPage = page(many.slice(200), { total: 250 })
    const more = deferred<BankTransactionsPage>()
    let secondReads = 0
    fetched.mockImplementation((query) => {
      if ((query?.offset ?? 0) === 0) return Promise.resolve(firstPage)
      secondReads += 1
      return secondReads === 1 ? more.promise : Promise.resolve(secondPage)
    })
    const pending = deferred<Placed>()
    placed.mockImplementationOnce(() => pending.promise)
    render(<Host />)
    await screen.findByText('Example Stall 200')
    fireEvent.change(selectFor('Example Stall 5'), { target: { value: 'category:5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    await act(async () => pending.resolve({ transaction: placedIn(many[4], 5), also_placed: 0 }))
    await act(async () => more.resolve(secondPage))
    await settle()
    await waitFor(() => expect(screen.getAllByRole('combobox')).toHaveLength(250))
    expect(screen.getByText('Example Stall 250')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })

  it('loses no rows when a placement made before Show more answers after it', async () => {
    const many = Array.from({ length: 250 }, (_, i) => txn({ id: 61_000 + i, merchant: `Example Booth ${i + 1}` }))
    const firstPage = page(many.slice(0, 200), { total: 250 })
    const secondPage = page(many.slice(200), { total: 250 })
    fetched.mockImplementation(async (query) => ((query?.offset ?? 0) === 0 ? firstPage : secondPage))
    const pending = deferred<Placed>()
    placed.mockImplementationOnce(() => pending.promise)
    render(<Host />)
    await screen.findByText('Example Booth 200')
    fireEvent.change(selectFor('Example Booth 5'), { target: { value: 'category:5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    await screen.findByText('Example Booth 250')
    const before = fetched.mock.calls.length
    await act(async () => pending.resolve({ transaction: placedIn(many[4], 5), also_placed: 0 }))
    await waitFor(() => expect(fetched.mock.calls.length).toBe(before + 2))
    expect(fetched.mock.calls.slice(before).map(([query]) => query?.offset)).toEqual([0, 200])
    await settle()
    expect(screen.getAllByRole('combobox')).toHaveLength(250)
  })
})

describe('the month', () => {
  it('reads a new month from its first page and shows only its rows', async () => {
    const october = txn({ merchant: 'Example Diner', spent_on: '2026-10-03', posted_on: '2026-10-04' })
    fetched.mockImplementation(async (query) =>
      query?.month === '2026-10-01' ? page([october], { month: '2026-10-01' }) : page([txn()]),
    )
    const { rerender } = render(<Host />)
    await screen.findByText('Example Market')
    rerender(<Host month="2026-10-01" />)
    await screen.findByText('Example Diner')
    expect(lastQuery()).toEqual({ month: '2026-10-01', state: 'all', limit: PAGE_SIZE, offset: 0 })
    expect(screen.queryByText('Example Market')).toBeNull()
  })

  it('leaves no earlier month’s rows to act on when the new month’s read fails', async () => {
    const october = txn({ merchant: 'Example Diner', spent_on: '2026-10-03', posted_on: '2026-10-04' })
    answer(page([txn()]))
    const { rerender } = render(<Host />)
    await screen.findByText('Example Market')
    fetched.mockRejectedValueOnce(new ApiError('', 503))
    rerender(<Host month="2026-10-01" />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain("Couldn't load the transactions")
    expect(screen.queryByText('Example Market')).toBeNull()
    expect(screen.queryAllByRole('combobox')).toHaveLength(0)
    answer(page([october], { month: '2026-10-01' }))
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    await screen.findByText('Example Diner')
    expect(lastQuery()).toMatchObject({ month: '2026-10-01', offset: 0 })
  })
})
