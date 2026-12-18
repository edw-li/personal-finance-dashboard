import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../api/client'

vi.mock('../../../api/connections', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/connections')>()),
  fetchConnections: vi.fn(),
  fetchAccountHoldings: vi.fn(),
  putAccountMapping: vi.fn(),
}))
vi.mock('../../../api/netWorth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/netWorth')>()),
  fetchAccounts: vi.fn(),
}))
// The page's Spending card reads its own routes; these suites are about the logins, so its read is
// left waiting rather than sent anywhere.
vi.mock('../../../api/spendingFeed', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/spendingFeed')>()),
  fetchSpendingFeed: vi.fn(() => new Promise(() => {})),
}))
vi.mock('../../../api/spending', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/spending')>()),
  fetchCategories: vi.fn(() => new Promise(() => {})),
}))
vi.mock('../../../api/household', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/household')>()),
  fetchHousehold: vi.fn(),
}))
import {
  fetchAccountHoldings,
  fetchConnections,
  putAccountMapping,
  type AccountHoldingsOut,
  type ConnectionAccountOut,
} from '../../../api/connections'
import { fetchHousehold } from '../../../api/household'
import { fetchAccounts } from '../../../api/netWorth'
import { clearSnapshots } from '../../../api/snapshotCache'
import ConnectionsPage from '../../../pages/ConnectionsPage'
import DetailPanelProvider from '../../details/DetailPanelProvider'
import { ConfirmProvider } from '../../feedback/confirm'
import ToastProvider from '../../ToastProvider'
import { ACCOUNTS, PEOPLE, external, login, overview } from './fixtures.testing'

// Split by a holding (2026-12-17 account connections spec §8.6): one brokerage account whose one
// holding fills a row of its own and whose rest fills another, by the server's division of the newest
// reading. Invented institution, symbols and figures.

function mount() {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <ConfirmProvider>
          <DetailPanelProvider>
            <ConnectionsPage />
          </DetailPanelProvider>
        </ConfirmProvider>
      </ToastProvider>
    </MemoryRouter>,
  )
}

const HOLDINGS: AccountHoldingsOut = {
  read_on: '2027-01-02',
  loan: '325.12',
  holdings: [
    {
      symbol: 'ACME', name: 'Acme Treasury Fund', units: '120.5', price: '100.43',
      value: '12101.82', rest: '38000.00', value_less_loan: '11776.70', rest_less_loan: '38325.12',
    },
    {
      symbol: 'XMPL', name: null, units: '40', price: '250.00',
      value: '10000.00', rest: '40101.82', value_less_loan: '9674.88', rest_less_loan: '40426.94',
    },
  ],
  unvalued: [],
}
const NOTHING_READ: AccountHoldingsOut = { read_on: null, loan: null, holdings: [], unvalued: [] }
/** Read, and holding nothing a split could be by: all cash, or everything sold. */
const NOTHING_HELD: AccountHoldingsOut = { read_on: '2027-01-02', loan: '0.00', holdings: [], unvalued: [] }

const invest = external(15, {
  name: 'Example Investment Account', mask: null, kind: 'investment', subtype: 'brokerage', last_balance: '50101.82',
})
const holdingMembers = [{ account_id: 21, kind: 'holding' as const }, { account_id: 13, kind: 'rest' as const }]
const holdingSplit = (lessLoan = false, invert = false): ConnectionAccountOut['mapping'] => ({
  mode: 'split', account_id: null, invert_sign: invert, members: holdingMembers,
  holding_symbol: 'ACME', holding_less_loan: lessLoan,
})
/** A bank login and a brokerage login, the brokerage's account as given. */
const brokerage = (account: ConnectionAccountOut = invest) =>
  overview({
    connections: [
      login({ accounts: [external(7)] }),
      login({ id: 2, provider: 'snaptrade', institution_name: 'Example Brokerage', accounts: [account] }),
    ],
  })

const fills = (name: string) => screen.findByRole('combobox', { name: `What ${name} fills` }) as Promise<HTMLSelectElement>
const openHolding = async () => {
  fireEvent.change(await fills('Example Investment Account'), { target: { value: 'holding' } })
  return screen.findByRole('dialog', { name: 'Split by a holding' })
}
const select = (dialog: HTMLElement, label: string) => within(dialog).getByLabelText(label) as HTMLSelectElement
const loanBox = (dialog: HTMLElement) =>
  within(dialog).getByRole('checkbox', { name: 'Take what is borrowed on margin out of this holding\'s value' }) as HTMLInputElement
/** Waits for the holdings to arrive: the holding select lists the first symbol. */
const loaded = (dialog: HTMLElement) =>
  waitFor(() => expect([...select(dialog, 'Holding').options].map((option) => option.value)).toContain('XMPL'))
const choose = (dialog: HTMLElement, symbol: string, holding: string, rest: string) => {
  fireEvent.change(select(dialog, 'Holding'), { target: { value: symbol } })
  fireEvent.change(select(dialog, `${symbol} goes to`), { target: { value: holding } })
  fireEvent.change(select(dialog, 'Everything else goes to'), { target: { value: rest } })
}

beforeEach(() => {
  clearSnapshots()
  vi.mocked(fetchConnections).mockResolvedValue(brokerage())
  vi.mocked(fetchAccountHoldings).mockResolvedValue(HOLDINGS)
  vi.mocked(fetchAccounts).mockResolvedValue(ACCOUNTS)
  vi.mocked(fetchHousehold).mockResolvedValue({ people: PEOPLE, marriage_date: null })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('Split by a holding: where it is offered', () => {
  it('is offered beside the split by ESPP shares for a brokerage account, and not for a bank account', async () => {
    mount()
    const options = [...(await fills('Example Investment Account')).options].map((option) => option.textContent)
    expect(options.slice(-3)).toEqual(['Split across accounts…', 'Split by ESPP shares…', 'Split by a holding…'])
    const bankOptions = [...(await fills('Everyday Checking ··1234')).options].map((option) => option.textContent)
    expect(bankOptions).not.toContain('Split by a holding…')
    expect(bankOptions.at(-1)).toBe('Split across accounts…')
  })

  it('shows a stored split as Split by its symbol whatever the provider, and says what each account holds', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      connections: [login({ accounts: [external(7), { ...invest, mapping: holdingSplit() }] })],
    }))
    mount()
    const fill = await fills('Example Investment Account')
    expect(fill.value).toBe('holding')
    expect(fill.selectedOptions[0].textContent).toBe('Split by ACME')
    const names = [...fill.options].map((option) => option.textContent)
    expect(names).toContain('Split across accounts…')
    expect(names).not.toContain('Split by a holding…')
    expect(screen.getByText('Example Brokerage (ACME), Rainy Day Savings (Everything else)')).toBeTruthy()
  })
})

describe('Split by a holding: the dialog’s states', () => {
  it('asks the server for the holdings when it opens, quietly, with Save quiet meanwhile', async () => {
    vi.mocked(fetchAccountHoldings).mockReturnValue(new Promise(() => {}))
    mount()
    const dialog = await openHolding()
    expect(fetchAccountHoldings).toHaveBeenCalledWith(15)
    expect(within(dialog).getByRole('status').textContent).toBe('Loading the holdings…')
    expect(within(dialog).getByText(/^One total is read from Example Investment Account\./)).toBeTruthy()
    const save = within(dialog).getByRole('button', { name: 'Save split' }) as HTMLButtonElement
    expect(save.getAttribute('aria-disabled')).toBe('true')
    expect(save.disabled).toBe(false)
    // The select on the Connections page stays on what is stored.
    expect((await fills('Example Investment Account')).value).toBe('unmapped')
  })

  it('lists each symbol held with its share count and price, and its name where there is one', async () => {
    mount()
    const dialog = await openHolding()
    await loaded(dialog)
    expect([...select(dialog, 'Holding').options].map((option) => option.textContent)).toEqual([
      'Choose a holding',
      'ACME (Acme Treasury Fund): 120.5 shares at $100.43',
      'XMPL: 40 shares at $250.00',
    ])
    expect(select(dialog, 'Holding').value).toBe('')
    expect(select(dialog, 'The holding goes to').value).toBe('')
    expect(select(dialog, 'Everything else goes to').value).toBe('')
    expect(loanBox(dialog).checked).toBe(false)
    expect(within(dialog).queryByRole('status')).toBeNull()
    expect([...select(dialog, 'The holding goes to').options].map((option) => option.textContent)).toEqual([
      'Choose an account', 'Everyday Checking', 'Rainy Day Savings', 'Plan Traditional', 'Plan Match', 'Example Brokerage', 'Example Loan',
    ])
  })

  it('says why the holdings could not be read and reads them again on Retry', async () => {
    vi.mocked(fetchAccountHoldings).mockRejectedValueOnce(new ApiError('Request timed out', 0))
    mount()
    const dialog = await openHolding()
    const banner = await within(dialog).findByRole('alert')
    expect(banner.textContent).toContain('Couldn\'t load the holdings — the request timed out')
    fireEvent.click(within(banner).getByRole('button', { name: 'Retry loading the holdings' }))
    await loaded(dialog)
    expect(fetchAccountHoldings).toHaveBeenCalledTimes(2)
    expect(within(dialog).queryByRole('alert')).toBeNull()
  })

  it('says when no holdings have been read yet, keeps Save quiet, and closes without asking', async () => {
    vi.mocked(fetchAccountHoldings).mockResolvedValue(NOTHING_READ)
    mount()
    const dialog = await openHolding()
    expect(await within(dialog).findByText(
      'The holdings are read with the balances: choose Read balances now, or wait for the next daily read.',
    )).toBeTruthy()
    fireEvent.change(select(dialog, 'The holding goes to'), { target: { value: '21' } })
    const save = within(dialog).getByRole('button', { name: 'Save split' })
    expect(save.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(save)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(putAccountMapping).not.toHaveBeenCalled()
    fireEvent.keyDown(select(dialog, 'Holding'), { key: 'Escape' })
    expect(screen.queryByRole('alertdialog', { name: 'Discard your changes?' })).toBeNull()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Split by a holding' })).toBeNull())
  })

  it('says when the last reading held nothing to split by, without sending the reader to read again', async () => {
    vi.mocked(fetchAccountHoldings).mockResolvedValue(NOTHING_HELD)
    mount()
    const dialog = await openHolding()
    expect(await within(dialog).findByText('Last read Jan 2, 2027: the account held nothing to split by.')).toBeTruthy()
    expect(within(dialog).queryByText(/choose Read balances now/)).toBeNull()
    expect(within(dialog).getByRole('button', { name: 'Save split' }).getAttribute('aria-disabled')).toBe('true')
  })
})

describe('Split by a holding: the figures', () => {
  it('shows the server’s figures for the chosen holding, naming the account its value goes to', async () => {
    mount()
    const dialog = await openHolding()
    await loaded(dialog)
    expect(within(dialog).queryByText(/^Last read/)).toBeNull()
    fireEvent.change(select(dialog, 'Holding'), { target: { value: 'ACME' } })
    expect(within(dialog).getByText('Last read Jan 2, 2027: 120.5 ACME shares at $100.43.')).toBeTruthy()
    expect(within(dialog).getByText('Borrowed on margin: $325.12.')).toBeTruthy()
    expect(within(dialog).getByText('ACME: $12,101.82. Everything else: $38,000.00.')).toBeTruthy()
    fireEvent.change(select(dialog, 'ACME goes to'), { target: { value: '21' } })
    expect(within(dialog).getByText('Example Brokerage: $12,101.82. Everything else: $38,000.00.')).toBeTruthy()
    fireEvent.change(select(dialog, 'Holding'), { target: { value: 'XMPL' } })
    expect(within(dialog).getByText('Last read Jan 2, 2027: 40 XMPL shares at $250.00.')).toBeTruthy()
    expect(within(dialog).getByText('Example Brokerage: $10,000.00. Everything else: $40,101.82.')).toBeTruthy()
  })

  it('switches to the figures less the loan when the box is ticked, and back when it is not', async () => {
    mount()
    const dialog = await openHolding()
    await loaded(dialog)
    choose(dialog, 'ACME', '21', '13')
    fireEvent.click(loanBox(dialog))
    expect(within(dialog).getByText('Example Brokerage: $11,776.70. Everything else: $38,325.12.')).toBeTruthy()
    expect(within(dialog).queryByText(/\$12,101\.82/)).toBeNull()
    expect(within(dialog).getByText('Borrowed on margin: $325.12.')).toBeTruthy()
    fireEvent.click(loanBox(dialog))
    expect(within(dialog).getByText('Example Brokerage: $12,101.82. Everything else: $38,000.00.')).toBeTruthy()
  })

  it('leaves out the loan line when nothing is borrowed', async () => {
    vi.mocked(fetchAccountHoldings).mockResolvedValue({
      ...HOLDINGS,
      loan: '0.00',
      holdings: HOLDINGS.holdings.map((holding) => ({
        ...holding, value_less_loan: holding.value, rest_less_loan: holding.rest,
      })),
    })
    mount()
    const dialog = await openHolding()
    await loaded(dialog)
    fireEvent.change(select(dialog, 'Holding'), { target: { value: 'ACME' } })
    fireEvent.click(loanBox(dialog))
    expect(within(dialog).queryByText(/Borrowed on margin/)).toBeNull()
    expect(within(dialog).getByText('ACME: $12,101.82. Everything else: $38,000.00.')).toBeTruthy()
  })

  it('says the loan figures come with the next read when the last reading has no cash figure', async () => {
    vi.mocked(fetchAccountHoldings).mockResolvedValue({
      ...HOLDINGS,
      loan: null,
      holdings: HOLDINGS.holdings.map((holding) => ({ ...holding, value_less_loan: null, rest_less_loan: null })),
    })
    mount()
    const dialog = await openHolding()
    await loaded(dialog)
    fireEvent.change(select(dialog, 'Holding'), { target: { value: 'ACME' } })
    expect(within(dialog).getByText('ACME: $12,101.82. Everything else: $38,000.00.')).toBeTruthy()
    fireEvent.click(loanBox(dialog))
    expect(within(dialog).getByText(
      'What is borrowed is read with the balances: the figures will show after the next read.',
    )).toBeTruthy()
    expect(within(dialog).queryByText(/Everything else: \$/)).toBeNull()
    expect(within(dialog).queryByText(/Borrowed on margin/)).toBeNull()
    expect(within(dialog).getByText('Last read Jan 2, 2027: 120.5 ACME shares at $100.43.')).toBeTruthy()
  })
})

describe('Split by a holding: saving', () => {
  it('refuses a missing holding, a missing account on either side and the same account twice before sending', async () => {
    mount()
    const dialog = await openHolding()
    await loaded(dialog)
    const save = within(dialog).getByRole('button', { name: 'Save split' })
    fireEvent.click(save)
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Choose the holding to split by.')
    fireEvent.change(select(dialog, 'Holding'), { target: { value: 'ACME' } })
    fireEvent.click(save)
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Choose an account for ACME.')
    fireEvent.change(select(dialog, 'ACME goes to'), { target: { value: '21' } })
    fireEvent.click(save)
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Choose an account for everything else.')
    fireEvent.change(select(dialog, 'Everything else goes to'), { target: { value: '21' } })
    fireEvent.click(save)
    expect((await within(dialog).findByRole('alert')).textContent).toBe('The two accounts must be different.')
    expect(putAccountMapping).not.toHaveBeenCalled()
  })

  it('sends the two members, the symbol, the loan choice and the stored sign, then closes', async () => {
    const directed = { ...invest, mapping: { ...holdingSplit(), mode: 'direct' as const, account_id: 21, invert_sign: true, members: [], holding_symbol: null } }
    vi.mocked(fetchConnections).mockResolvedValue(brokerage(directed))
    const saved = { ...invest, mapping: holdingSplit(true, true) }
    vi.mocked(putAccountMapping).mockResolvedValue(saved)
    mount()
    const dialog = await openHolding()
    await loaded(dialog)
    vi.mocked(fetchConnections).mockResolvedValue(brokerage(saved))
    choose(dialog, 'ACME', '21', '13')
    fireEvent.click(loanBox(dialog))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save split' }))
    await waitFor(() => expect(putAccountMapping).toHaveBeenCalledTimes(1))
    expect(vi.mocked(putAccountMapping).mock.calls[0]).toEqual([15, {
      mode: 'split',
      invert_sign: true,
      members: [{ account_id: 21, kind: 'holding' }, { account_id: 13, kind: 'rest' }],
      holding_symbol: 'ACME',
      holding_less_loan: true,
    }])
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Split by a holding' })).toBeNull())
    await waitFor(async () => expect((await fills('Example Investment Account')).selectedOptions[0].textContent).toBe('Split by ACME'))
  })

  it('shows a server refusal as its own sentence and stays open', async () => {
    vi.mocked(putAccountMapping).mockRejectedValue(new ApiError('Choose the holding to split by.', 422))
    mount()
    const dialog = await openHolding()
    await loaded(dialog)
    choose(dialog, 'XMPL', '21', '13')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save split' }))
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Choose the holding to split by.')
    expect(screen.getByRole('dialog', { name: 'Split by a holding' })).toBeTruthy()
  })

  it('asks before throwing away choices that could be saved', async () => {
    mount()
    const dialog = await openHolding()
    await loaded(dialog)
    fireEvent.change(select(dialog, 'Holding'), { target: { value: 'ACME' } })
    fireEvent.keyDown(select(dialog, 'Holding'), { key: 'Escape' })
    expect(screen.getByRole('alertdialog', { name: 'Discard your changes?' })).toBeTruthy()
  })

  it('asks before it replaces a split by ESPP shares, and saves only on yes', async () => {
    const shareSplit = { ...holdingSplit(), members: [{ account_id: 21, kind: 'espp' as const }, { account_id: 13, kind: 'rest' as const }], holding_symbol: null }
    vi.mocked(fetchConnections).mockResolvedValue(brokerage({ ...invest, mapping: shareSplit }))
    vi.mocked(putAccountMapping).mockResolvedValue({ ...invest, mapping: holdingSplit() })
    mount()
    const dialog = await openHolding()
    await loaded(dialog)
    // The ESPP split's accounts are not this split's: the dialog opens empty.
    expect(select(dialog, 'Holding').value).toBe('')
    expect(select(dialog, 'The holding goes to').value).toBe('')
    choose(dialog, 'ACME', '21', '13')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save split' }))
    const question = await screen.findByRole('alertdialog', { name: 'Replace the split by ESPP shares?' })
    fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog', { name: 'Replace the split by ESPP shares?' })).toBeNull())
    expect(putAccountMapping).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Split by a holding' })).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save split' }))
    const again = await screen.findByRole('alertdialog', { name: 'Replace the split by ESPP shares?' })
    fireEvent.click(within(again).getByRole('button', { name: 'Replace the split' }))
    await waitFor(() => expect(putAccountMapping).toHaveBeenCalledTimes(1))
  })

  it('asks before it replaces a split across accounts', async () => {
    const contribution = {
      ...holdingSplit(), holding_symbol: null,
      members: [{ account_id: 33, kind: 'pre_tax' as const }, { account_id: 34, kind: 'employer_match' as const }],
    }
    vi.mocked(fetchConnections).mockResolvedValue(brokerage({ ...invest, mapping: contribution }))
    mount()
    const dialog = await openHolding()
    await loaded(dialog)
    choose(dialog, 'ACME', '21', '13')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save split' }))
    expect(await screen.findByRole('alertdialog', { name: 'Replace the split across 2 accounts?' })).toBeTruthy()
    expect(putAccountMapping).not.toHaveBeenCalled()
  })
})

describe('Split by a holding: a stored split', () => {
  it('opens Edit split on what is stored', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(brokerage({ ...invest, mapping: holdingSplit(true) }))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit split for Example Investment Account' }))
    const dialog = await screen.findByRole('dialog', { name: 'Split by a holding' })
    await loaded(dialog)
    expect(select(dialog, 'Holding').value).toBe('ACME')
    expect(select(dialog, 'ACME goes to').value).toBe('21')
    expect(select(dialog, 'Everything else goes to').value).toBe('13')
    expect(loanBox(dialog).checked).toBe(true)
    expect(within(dialog).getByText('Example Brokerage: $11,776.70. Everything else: $38,325.12.')).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'Split across accounts' })).toBeNull()
    expect(screen.queryByRole('dialog', { name: 'Split by ESPP shares' })).toBeNull()
    // Opened as stored: nothing to lose yet.
    fireEvent.keyDown(select(dialog, 'Holding'), { key: 'Escape' })
    expect(screen.queryByRole('alertdialog', { name: 'Discard your changes?' })).toBeNull()
  })

  it('still offers the stored symbol when the last reading no longer holds it', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(brokerage({ ...invest, mapping: holdingSplit() }))
    vi.mocked(fetchAccountHoldings).mockResolvedValue({ ...HOLDINGS, holdings: [HOLDINGS.holdings[1]] })
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit split for Example Investment Account' }))
    const dialog = await screen.findByRole('dialog', { name: 'Split by a holding' })
    await loaded(dialog)
    const holding = select(dialog, 'Holding')
    expect(holding.value).toBe('ACME')
    expect([...holding.options].map((option) => option.textContent)).toEqual([
      'Choose a holding', 'XMPL: 40 shares at $250.00', 'ACME: none held when last read',
    ])
    expect(within(dialog).getByText('Last read Jan 2, 2027: the account held no ACME.')).toBeTruthy()
    expect(within(dialog).queryByText(/Everything else: \$/)).toBeNull()
  })

  it('says a stored holding that could not be valued was held, not sold', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(brokerage({ ...invest, mapping: holdingSplit() }))
    vi.mocked(fetchAccountHoldings).mockResolvedValue({ ...HOLDINGS, holdings: [HOLDINGS.holdings[1]], unvalued: ['ACME'] })
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit split for Example Investment Account' }))
    const dialog = await screen.findByRole('dialog', { name: 'Split by a holding' })
    await loaded(dialog)
    expect([...select(dialog, 'Holding').options].map((option) => option.textContent)).toEqual([
      'Choose a holding', 'XMPL: 40 shares at $250.00', 'ACME: could not be valued when last read',
    ])
    expect(within(dialog).getByText('Last read Jan 2, 2027: the account\'s ACME could not be valued.')).toBeTruthy()
    expect(within(dialog).queryByText(/held no ACME/)).toBeNull()
  })

  it('lets a stored split be changed when the account has since sold everything', async () => {
    const stored = { ...invest, mapping: holdingSplit() }
    vi.mocked(fetchConnections).mockResolvedValue(brokerage(stored))
    vi.mocked(fetchAccountHoldings).mockResolvedValue(NOTHING_HELD)
    vi.mocked(putAccountMapping).mockResolvedValue({ ...invest, mapping: holdingSplit(true) })
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit split for Example Investment Account' }))
    const dialog = await screen.findByRole('dialog', { name: 'Split by a holding' })
    expect(await within(dialog).findByText('Last read Jan 2, 2027: the account held no ACME.')).toBeTruthy()
    // Reading again would not bring the holding back, and the stored choices are still the reader's to change.
    expect(within(dialog).queryByText(/choose Read balances now/)).toBeNull()
    expect(within(dialog).queryByText(/held nothing to split by/)).toBeNull()
    const save = within(dialog).getByRole('button', { name: 'Save split' })
    expect(save.getAttribute('aria-disabled')).not.toBe('true')
    fireEvent.click(loanBox(dialog))
    fireEvent.click(save)
    await waitFor(() => expect(putAccountMapping).toHaveBeenCalledTimes(1))
    expect(vi.mocked(putAccountMapping).mock.calls[0]).toEqual([15, {
      mode: 'split',
      invert_sign: false,
      members: [{ account_id: 21, kind: 'holding' }, { account_id: 13, kind: 'rest' }],
      holding_symbol: 'ACME',
      holding_less_loan: true,
    }])
  })

  it('says a stored account that is no longer offered needs choosing again, and keeps Save quiet until it is', async () => {
    // Account 30 is a derived parent now: a split may not name it.
    vi.mocked(fetchConnections).mockResolvedValue(brokerage({
      ...invest, mapping: { ...holdingSplit(), members: [{ account_id: 30, kind: 'holding' }, { account_id: 13, kind: 'rest' }] },
    }))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit split for Example Investment Account' }))
    const dialog = await screen.findByRole('dialog', { name: 'Split by a holding' })
    await loaded(dialog)
    const holding = select(dialog, 'ACME goes to')
    expect(holding.value).toBe('')
    expect(within(dialog).getByText('Example Plan, saved here, can no longer be chosen. Choose another account.')).toBeTruthy()
    const save = within(dialog).getByRole('button', { name: 'Save split' })
    expect(save.getAttribute('aria-disabled')).toBe('true')
    fireEvent.change(holding, { target: { value: '21' } })
    expect(save.getAttribute('aria-disabled')).toBeNull()
    expect(within(dialog).queryByText(/can no longer be chosen/)).toBeNull()
  })

  it('asks before one account replaces it, in its own words, and puts the select back on no', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(brokerage({ ...invest, mapping: holdingSplit() }))
    vi.mocked(putAccountMapping).mockResolvedValue({
      ...invest, mapping: { ...holdingSplit(), mode: 'direct', account_id: 21, members: [], holding_symbol: null },
    })
    mount()
    const fill = await fills('Example Investment Account')
    fireEvent.change(fill, { target: { value: '21' } })
    expect(await screen.findByText('Replace the split by ACME?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(fill.value).toBe('holding'))
    expect(putAccountMapping).not.toHaveBeenCalled()
    fireEvent.change(fill, { target: { value: '21' } })
    fireEvent.click(await screen.findByRole('button', { name: 'Replace the split' }))
    await waitFor(() => expect(putAccountMapping).toHaveBeenCalledWith(15, { mode: 'direct', account_id: 21 }))
  })

  it('flips the stored sign, sending the symbol and the loan choice with the members', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(brokerage({ ...invest, mapping: holdingSplit(true) }))
    vi.mocked(putAccountMapping).mockResolvedValue({ ...invest, mapping: holdingSplit(true, true) })
    mount()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Example Investment Account stored as negative' }))
    await waitFor(() => expect(putAccountMapping).toHaveBeenCalledWith(15, {
      mode: 'split', invert_sign: true, members: holdingMembers, holding_symbol: 'ACME', holding_less_loan: true,
    }))
  })

  it('leaves the contribution and ESPP dialogs to their own splits: each opens empty from a split by a holding', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(brokerage({ ...invest, mapping: holdingSplit() }))
    mount()
    fireEvent.change(await fills('Example Investment Account'), { target: { value: 'split' } })
    const split = await screen.findByRole('dialog', { name: 'Split across accounts' })
    expect(select(split, 'Dashboard account, row 1').value).toBe('')
    expect(select(split, 'What goes in, row 1').value).toBe('')
    expect(within(split).queryByLabelText('Dashboard account, row 3')).toBeNull()
    fireEvent.click(within(split).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Split across accounts' })).toBeNull())
    fireEvent.change(await fills('Example Investment Account'), { target: { value: 'shares' } })
    const shares = await screen.findByRole('dialog', { name: 'Split by ESPP shares' })
    expect(select(shares, 'ESPP shares go to').value).toBe('')
    expect(select(shares, 'Everything else goes to').value).toBe('')
    expect(fetchAccountHoldings).not.toHaveBeenCalled()
  })

  it('opens the ESPP dialog for a stored split by ESPP shares and the contribution dialog for a contribution split', async () => {
    const espp = { ...invest, mapping: { ...holdingSplit(), holding_symbol: null, members: [{ account_id: 21, kind: 'espp' as const }, { account_id: 13, kind: 'rest' as const }] } }
    const plan = { ...external(16, { name: 'Example Plan Total', mask: null }), mapping: { ...holdingSplit(), holding_symbol: null, members: [{ account_id: 33, kind: 'pre_tax' as const }, { account_id: 34, kind: 'employer_match' as const }] } }
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      connections: [login({ id: 2, provider: 'snaptrade', institution_name: 'Example Brokerage', accounts: [espp, plan] })],
    }))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit split for Example Investment Account' }))
    const shares = await screen.findByRole('dialog', { name: 'Split by ESPP shares' })
    expect(select(shares, 'ESPP shares go to').value).toBe('21')
    fireEvent.click(within(shares).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Split by ESPP shares' })).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Edit split for Example Plan Total' }))
    const split = await screen.findByRole('dialog', { name: 'Split across accounts' })
    expect(select(split, 'Dashboard account, row 1').value).toBe('33')
    expect(screen.queryByRole('dialog', { name: 'Split by a holding' })).toBeNull()
    expect(fetchAccountHoldings).not.toHaveBeenCalled()
  })
})
