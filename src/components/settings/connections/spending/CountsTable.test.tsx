import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../../api/client'

vi.mock('../../../../api/spendingFeed', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../api/spendingFeed')>()),
  putSpendingAccount: vi.fn(),
}))
import { putSpendingAccount, type SpendingFeedAccount } from '../../../../api/spendingFeed'
import CountsTable from './CountsTable'
import { forgetSpendingDefaultsForTests } from './spendingDefaults'
import { feed, feedAccount, spending } from './spendingFixtures.testing'

// Which accounts count as spending (spending-from-transactions spec §10.2). Invented names only.

function mount(card = spending(), onSaved = vi.fn()) {
  const view = render(<CountsTable accounts={card.accounts} feeds={card.feeds} onSaved={onSaved} />)
  return { ...view, onSaved }
}

const box = (name: string) => screen.getByRole('checkbox', { name: `${name} counts as spending` }) as HTMLInputElement
const rowOf = (id: number) => document.querySelector(`[data-spending-account="${id}"]`) as HTMLElement

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  forgetSpendingDefaultsForTests()
})

describe('CountsTable — what each account is and has read', () => {
  it('lists every account with its login, mask, type, switch and what has been read', () => {
    mount()
    const table = screen.getByRole('table', { name: 'Which accounts count as spending' })
    const cells = (row: Element) => [...row.querySelectorAll('td')].map((cell) => cell.textContent)
    expect([...table.querySelectorAll('[data-spending-account]')].map(cells)).toEqual([
      ['Example Bank · Everyday Checking ··1234', 'checking', '', '412 since Jan 3, 2025'],
      ['Example Bank · Example Card ··9876', 'credit card', '', '230 since Feb 11, 2025'],
      ['Example Bank · Rainy Day Savings ··5555', 'savings', '', '12 since Dec 30, 2024'],
    ])
    expect(box('Example Bank · Everyday Checking ··1234').checked).toBe(true)
    expect(box('Example Bank · Rainy Day Savings ··5555').checked).toBe(false)
  })

  it('names the account in the switch’s accessible name, the visible column header in it too', () => {
    mount()
    const checkbox = box('Example Bank · Example Card ··9876')
    expect(checkbox.getAttribute('aria-label')).toBe('Example Bank · Example Card ··9876 counts as spending')
    expect(screen.getByRole('columnheader', { name: 'Counts as spending' })).toBeTruthy()
  })

  it('says a login does not share transactions, and that history is still arriving', () => {
    mount(spending({
      accounts: [
        feedAccount(7, { connection_id: 2, transactions: 0, oldest_on: null }),
        feedAccount(8, { connection_id: 3, institution_name: 'Example Card Co', name: 'Card', mask: '2222', transactions: 0, oldest_on: null }),
        feedAccount(9, { connection_id: 4, institution_name: 'Example Credit Union', name: 'Share Draft', mask: '3333', transactions: 0, oldest_on: null }),
      ],
      feeds: [
        feed({ connection_id: 2, status: 'none' }),
        feed({ connection_id: 3, institution_name: 'Example Card Co', status: 'waiting' }),
      ],
    }))
    expect(rowOf(7).lastElementChild?.textContent).toBe('This login does not share transactions')
    expect(rowOf(8).lastElementChild?.textContent).toBe('History still arriving')
    // Linked and not read yet: no feed row at all.
    expect(rowOf(9).lastElementChild?.textContent).toBe('None yet')
  })

  it('says a feed’s failure once, under that login’s accounts', () => {
    mount(spending({
      accounts: [
        feedAccount(7, { connection_id: 2 }),
        feedAccount(8, { connection_id: 2, name: 'Example Card', mask: '9876' }),
        feedAccount(11, { connection_id: 5, institution_name: 'Example Card Co', name: 'Card', mask: '2222' }),
      ],
      feeds: [
        feed({ connection_id: 2, detail: 'Example Bank could not be reached.' }),
        feed({ connection_id: 5, institution_name: 'Example Card Co' }),
      ],
    }))
    const notes = screen.getAllByText('Example Bank could not be reached.')
    expect(notes).toHaveLength(1)
    const group = notes[0].closest('tbody') as HTMLElement
    // The last row of Example Bank's group, after both of its accounts.
    expect(group.lastElementChild).toBe(notes[0].closest('tr'))
    expect(within(group).getAllByRole('checkbox')).toHaveLength(2)
    expect(notes[0].closest('td')?.getAttribute('colspan')).toBe('4')
  })

  it('draws nothing under a login whose feed is well', () => {
    mount()
    expect(document.querySelectorAll('.connections-note-row')).toHaveLength(0)
  })

  it('says under its name that an account is also linked through another login and counted once', () => {
    mount(spending({
      accounts: [
        feedAccount(7, { connection_id: 2 }),
        feedAccount(11, { connection_id: 3, counts: false, same_as: 7 }),
      ],
      feeds: [feed({ connection_id: 2 }), feed({ connection_id: 3 })],
    }))
    const first = rowOf(7).querySelector('td') as HTMLElement
    expect(first.textContent).toBe('Example Bank · Everyday Checking ··1234')
    expect(first.querySelector('.settings-note')).toBeNull()
    const double = rowOf(11).querySelector('td') as HTMLElement
    expect(double.querySelector('.connections-account-stack')).not.toBeNull()
    expect(double.querySelector('.settings-note')?.textContent).toBe(
      'Also linked through another login and counted there. This one is used only for the days before that login’s history starts.',
    )
    // Its box is off, and stays the reader's to turn on; its name is still the switch's name.
    const checkbox = within(rowOf(11)).getByRole('checkbox') as HTMLInputElement
    expect(checkbox.checked).toBe(false)
    expect(checkbox.getAttribute('aria-label')).toBe('Example Bank · Everyday Checking ··1234 counts as spending')
  })

  it('says so when the reader counts both', () => {
    mount(spending({
      accounts: [
        feedAccount(7, { connection_id: 2 }),
        feedAccount(11, { connection_id: 3, counts: true, by_default: false, same_as: 7 }),
      ],
      feeds: [feed({ connection_id: 2 }), feed({ connection_id: 3 })],
    }))
    expect(rowOf(11).querySelector('.settings-note')?.textContent).toBe(
      'Also linked through another login and counted from both. Turn one off if they are the same account.',
    )
  })
})

describe('CountsTable — the switch saves on change', () => {
  it('saves the account’s new setting and hands the answer back', async () => {
    const answer: SpendingFeedAccount = feedAccount(9, { name: 'Rainy Day Savings', mask: '5555', counts: true, by_default: false })
    vi.mocked(putSpendingAccount).mockResolvedValue(answer)
    const { onSaved } = mount()
    const checkbox = box('Example Bank · Rainy Day Savings ··5555')
    fireEvent.click(checkbox)
    expect(checkbox.checked).toBe(true)
    await waitFor(() => expect(putSpendingAccount).toHaveBeenCalledWith(9, true))
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(answer))
  })

  it('keeps one save in flight, the latest choice winning, and never drops the caret', async () => {
    let answer: (saved: SpendingFeedAccount) => void = () => {}
    vi.mocked(putSpendingAccount)
      .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
      .mockResolvedValueOnce(feedAccount(7, { counts: true }))
    const { onSaved } = mount()
    const checkbox = box('Example Bank · Everyday Checking ··1234')
    checkbox.focus()
    fireEvent.click(checkbox) // off
    fireEvent.click(checkbox) // on again, while the first is on the wire
    fireEvent.click(checkbox) // off once more: the latest
    expect(putSpendingAccount).toHaveBeenCalledTimes(1)
    expect(checkbox.checked).toBe(false)
    expect(checkbox.disabled).toBe(false)
    expect(document.activeElement).toBe(checkbox)
    expect(checkbox.getAttribute('aria-busy')).toBe('true')
    // The first answer is what the reader last asked for: nothing more is sent.
    answer(feedAccount(7, { counts: false }))
    await waitFor(() => expect(checkbox.getAttribute('aria-busy')).toBeNull())
    expect(putSpendingAccount).toHaveBeenCalledTimes(1)
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('sends the latest choice once the first answer is in, when it differs', async () => {
    let answer: (saved: SpendingFeedAccount) => void = () => {}
    vi.mocked(putSpendingAccount)
      .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
      .mockResolvedValueOnce(feedAccount(7, { counts: true }))
    mount()
    const checkbox = box('Example Bank · Everyday Checking ··1234')
    fireEvent.click(checkbox) // off
    fireEvent.click(checkbox) // on again
    answer(feedAccount(7, { counts: false }))
    await waitFor(() => expect(putSpendingAccount).toHaveBeenCalledTimes(2))
    expect(vi.mocked(putSpendingAccount).mock.calls[1]).toEqual([7, true])
  })

  it('puts the box back on a refusal and says why beside it', async () => {
    vi.mocked(putSpendingAccount).mockRejectedValue(new ApiError('That account is no longer read.', 404))
    const { onSaved } = mount()
    const checkbox = box('Example Bank · Everyday Checking ··1234')
    fireEvent.click(checkbox)
    const refusal = await screen.findByRole('alert')
    expect(refusal.textContent).toBe('That account is no longer read.')
    expect(checkbox.checked).toBe(true)
    expect(checkbox.getAttribute('aria-invalid')).toBe('true')
    expect(checkbox.getAttribute('aria-describedby')).toBe(refusal.id)
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('clears the refusal on the next choice', async () => {
    vi.mocked(putSpendingAccount)
      .mockRejectedValueOnce(new ApiError('That account is no longer read.', 404))
      .mockResolvedValueOnce(feedAccount(7, { counts: false }))
    mount()
    const checkbox = box('Example Bank · Everyday Checking ··1234')
    fireEvent.click(checkbox)
    await screen.findByRole('alert')
    fireEvent.click(checkbox)
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('says the server’s own words for a save that failed on the way', async () => {
    vi.mocked(putSpendingAccount).mockRejectedValue(new ApiError('Request timed out', 0))
    mount()
    fireEvent.click(box('Example Bank · Everyday Checking ··1234'))
    expect((await screen.findByRole('alert')).textContent).toBe('the request timed out')
  })
})

// Review finding 7: the API takes `counts: null` for "back to the type's default", and an account
// on its default reports `by_default: true`. Returning the switch to the value an account has by
// default sends null, so an account standing behind another login gets its fill of the earlier
// days back instead of an explicit off. The default is learnt from the card's own data (an account
// on its default shows it in `counts`) and remembered for the session; no copy of the server's
// type rule is kept here.
describe('CountsTable — back to the default', () => {
  const table = (accounts: SpendingFeedAccount[]) => (
    <CountsTable accounts={accounts} feeds={[feed()]} onSaved={() => {}} />
  )
  const checking = (overrides: Partial<SpendingFeedAccount> = {}) => feedAccount(7, overrides)
  const behind = (overrides: Partial<SpendingFeedAccount> = {}) =>
    feedAccount(11, { name: 'Card', mask: '2222', counts: false, by_default: true, same_as: 8, ...overrides })

  it('sends the boolean when a plain account goes away from its default, and null when it comes back', async () => {
    vi.mocked(putSpendingAccount).mockResolvedValueOnce(checking({ counts: false, by_default: false }))
    const view = render(table([checking()]))
    fireEvent.click(box('Example Bank · Everyday Checking ··1234'))
    await waitFor(() => expect(putSpendingAccount).toHaveBeenCalledWith(7, false))
    view.rerender(table([checking({ counts: false, by_default: false })]))
    vi.mocked(putSpendingAccount).mockResolvedValueOnce(checking())
    fireEvent.click(box('Example Bank · Everyday Checking ··1234'))
    await waitFor(() => expect(putSpendingAccount).toHaveBeenCalledTimes(2))
    expect(vi.mocked(putSpendingAccount).mock.calls[1]).toEqual([7, null])
  })

  it('turns an account standing behind another login on with true, and off again with null', async () => {
    vi.mocked(putSpendingAccount).mockResolvedValueOnce(behind({ counts: true, by_default: false }))
    const view = render(table([behind()]))
    fireEvent.click(box('Example Bank · Card ··2222'))
    await waitFor(() => expect(putSpendingAccount).toHaveBeenCalledWith(11, true))
    view.rerender(table([behind({ counts: true, by_default: false })]))
    vi.mocked(putSpendingAccount).mockResolvedValueOnce(behind())
    fireEvent.click(box('Example Bank · Card ··2222'))
    await waitFor(() => expect(putSpendingAccount).toHaveBeenCalledTimes(2))
    expect(vi.mocked(putSpendingAccount).mock.calls[1]).toEqual([11, null])
  })

  it('sends null for the latest choice when it is the default, even while a save is on the wire', async () => {
    let answer: (saved: SpendingFeedAccount) => void = () => {}
    vi.mocked(putSpendingAccount)
      .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
      .mockResolvedValueOnce(checking())
    render(table([checking()]))
    const checkbox = box('Example Bank · Everyday Checking ··1234')
    fireEvent.click(checkbox) // off
    fireEvent.click(checkbox) // on again: the default
    answer(checking({ counts: false, by_default: false }))
    await waitFor(() => expect(putSpendingAccount).toHaveBeenCalledTimes(2))
    expect(vi.mocked(putSpendingAccount).mock.calls).toEqual([[7, false], [7, null]])
  })

  it('remembers a default for the session, past the table being drawn again', async () => {
    const first = render(table([checking()]))
    first.unmount()
    vi.mocked(putSpendingAccount).mockResolvedValueOnce(checking())
    render(table([checking({ counts: false, by_default: false })]))
    fireEvent.click(box('Example Bank · Everyday Checking ··1234'))
    await waitFor(() => expect(putSpendingAccount).toHaveBeenCalledWith(7, null))
  })

  it('learns the default from a save’s answer', async () => {
    // Arrived overridden: the default is not known until the server answers with it.
    vi.mocked(putSpendingAccount).mockResolvedValueOnce(behind())
    const view = render(table([behind({ counts: true, by_default: false })]))
    view.rerender(table([behind({ counts: true, by_default: false })]))
    fireEvent.click(box('Example Bank · Card ··2222'))
    await waitFor(() => expect(putSpendingAccount).toHaveBeenCalledWith(11, false))
    // The answer says false is its default: the next press away sends true, and back sends null.
    view.rerender(table([behind()]))
    vi.mocked(putSpendingAccount).mockResolvedValueOnce(behind({ counts: true, by_default: false }))
    fireEvent.click(box('Example Bank · Card ··2222'))
    await waitFor(() => expect(putSpendingAccount).toHaveBeenCalledTimes(2))
    view.rerender(table([behind({ counts: true, by_default: false })]))
    vi.mocked(putSpendingAccount).mockResolvedValueOnce(behind())
    fireEvent.click(box('Example Bank · Card ··2222'))
    await waitFor(() => expect(putSpendingAccount).toHaveBeenCalledTimes(3))
    expect(vi.mocked(putSpendingAccount).mock.calls).toEqual([[11, false], [11, true], [11, null]])
  })

  it('sends the plain boolean for an account that arrives overridden and whose default is not known', async () => {
    vi.mocked(putSpendingAccount).mockResolvedValueOnce(checking({ counts: true, by_default: false }))
    render(table([checking({ counts: false, by_default: false })]))
    fireEvent.click(box('Example Bank · Everyday Checking ··1234'))
    await waitFor(() => expect(putSpendingAccount).toHaveBeenCalledWith(7, true))
  })
})
