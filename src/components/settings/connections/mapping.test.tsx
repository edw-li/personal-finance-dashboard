import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../api/client'

vi.mock('../../../api/connections', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/connections')>()),
  fetchConnections: vi.fn(),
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
import { fetchConnections, putAccountMapping } from '../../../api/connections'
import { fetchHousehold } from '../../../api/household'
import { fetchAccounts } from '../../../api/netWorth'
import { clearSnapshots } from '../../../api/snapshotCache'
import ConnectionsPage from '../../../pages/ConnectionsPage'
import DetailPanelProvider from '../../details/DetailPanelProvider'
import { ConfirmProvider } from '../../feedback/confirm'
import ToastProvider from '../../ToastProvider'
import { ACCOUNTS, PEOPLE, external, login, overview } from './fixtures.testing'

// "Fills" and the split dialog (2026-12-17 account connections spec §11.2, §10.3).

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

const plan = external(9, {
  name: 'Example Plan Total', mask: null, kind: 'investment', subtype: '401k', last_balance: '81234.10',
})
/** The overview the server answers after each save: account 7 as the last save left it. */
function followSaves() {
  vi.mocked(putAccountMapping).mockImplementation(async () => {
    throw new Error('no answer queued')
  })
  vi.mocked(fetchConnections).mockImplementation(async () => {
    const answers = vi.mocked(putAccountMapping).mock.results.filter((result) => result.type === 'return')
    let held = external(7)
    for (const result of answers) {
      const saved = await (result.value as Promise<ReturnType<typeof external>>).catch(() => null)
      if (saved !== null && saved.id === 7) held = saved
    }
    return overview({ connections: [login({ accounts: [held, plan] })] })
  })
}

const fills = (name: string) => screen.findByRole('combobox', { name: `What ${name} fills` }) as Promise<HTMLSelectElement>

beforeEach(() => {
  clearSnapshots()
  vi.mocked(fetchConnections).mockResolvedValue(overview({
    connections: [login({ accounts: [external(7), plan] })],
  }))
  vi.mocked(fetchAccounts).mockResolvedValue(ACCOUNTS)
  vi.mocked(fetchHousehold).mockResolvedValue({ people: PEOPLE, marriage_date: null })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('Fills (§11.2)', () => {
  it('lists only legal targets, grouped as the roster groups them, derived parents left out', async () => {
    mount()
    const select = await fills('Everyday Checking ··1234')
    expect([...select.querySelectorAll('optgroup')].map((group) => group.label)).toEqual([
      'Cash', 'Pre-tax', 'Taxable', 'Liabilities',
    ])
    expect([...select.options].map((option) => option.textContent)).toEqual([
      'Nothing yet',
      'Ignore this account',
      'Everyday Checking',
      'Rainy Day Savings',
      'Plan Traditional',
      'Plan Match',
      'Example Brokerage',
      'Example Loan',
      'Split across accounts…',
    ])
  })

  it('leaves another account’s split members out of the targets', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      connections: [login({ accounts: [
        external(7),
        { ...plan, mapping: { mode: 'split', account_id: null, invert_sign: false, holding_symbol: null, holding_less_loan: false, members: [
          { account_id: 33, kind: 'pre_tax' }, { account_id: 34, kind: 'employer_match' },
        ] } },
      ] })],
    }))
    mount()
    const select = await fills('Everyday Checking ··1234')
    const names = [...select.options].map((option) => option.textContent)
    expect(names).not.toContain('Plan Traditional')
    expect(names).not.toContain('Plan Match')
    // The split's own control says what it holds.
    expect(screen.getByText('Plan Traditional (Traditional contributions), Plan Match (Employer match)')).toBeTruthy()
    expect((await fills('Example Plan Total')).selectedOptions[0].textContent).toBe('Split across 2 accounts')
  })

  it('saves a direct target on change, keeping the stored sign flag', async () => {
    const saved = external(7, { mapping: { mode: 'direct', account_id: 12, invert_sign: false, holding_symbol: null, holding_less_loan: false, members: [] } })
    vi.mocked(putAccountMapping).mockResolvedValue(saved)
    mount()
    await fills('Everyday Checking ··1234')
    // The overview read after the save is the server's, with the new mapping in it.
    vi.mocked(fetchConnections).mockResolvedValue(overview({ connections: [login({ accounts: [saved, plan] })] }))
    fireEvent.change(await fills('Everyday Checking ··1234'), { target: { value: '12' } })
    await waitFor(() => expect(putAccountMapping).toHaveBeenCalledWith(7, { mode: 'direct', account_id: 12 }))
    await waitFor(async () => expect((await fills('Everyday Checking ··1234')).value).toBe('12'))
    expect(screen.getByRole('checkbox', { name: 'Everyday Checking ··1234 stored as negative' })).toBeTruthy()
  })

  it('ignores and unmaps', async () => {
    followSaves()
    vi.mocked(putAccountMapping).mockResolvedValue(external(7, { mapping: { mode: 'ignored', account_id: null, invert_sign: false, holding_symbol: null, holding_less_loan: false, members: [] } }))
    mount()
    fireEvent.change(await fills('Everyday Checking ··1234'), { target: { value: 'ignored' } })
    await waitFor(() => expect(putAccountMapping).toHaveBeenCalledWith(7, { mode: 'ignored' }))
    await waitFor(async () => expect((await fills('Everyday Checking ··1234')).value).toBe('ignored'))
    vi.mocked(putAccountMapping).mockResolvedValue(external(7))
    fireEvent.change(await fills('Everyday Checking ··1234'), { target: { value: 'unmapped' } })
    await waitFor(() => expect(putAccountMapping).toHaveBeenCalledWith(7, { mode: 'unmapped' }))
  })

  it('says a refusal beside the control and puts the control back on the stored value', async () => {
    vi.mocked(putAccountMapping).mockRejectedValue(
      new ApiError('Example Loan is the sum of its components: link the components instead', 422),
    )
    mount()
    const select = await fills('Everyday Checking ··1234')
    fireEvent.change(select, { target: { value: '40' } })
    const refusal = await screen.findByText('Example Loan is the sum of its components: link the components instead')
    expect(refusal.getAttribute('role')).toBe('alert')
    expect(select.parentElement?.contains(refusal)).toBe(true)
    await waitFor(() => expect(select.value).toBe('unmapped'))
  })

  it('saves one choice at a time, the latest winning, and the select keeps the caret meanwhile', async () => {
    // Windows fires change on every arrow key in a closed select: 12, then 13, then 21 in a row.
    followSaves()
    let answer: (saved: ReturnType<typeof external>) => void = () => {}
    vi.mocked(putAccountMapping)
      .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
      .mockImplementationOnce(async (_id, body) => external(7, {
        mapping: { mode: 'direct', account_id: (body as { account_id: number }).account_id, invert_sign: false, holding_symbol: null, holding_less_loan: false, members: [] },
      }))
    mount()
    const select = await fills('Everyday Checking ··1234')
    select.focus()
    fireEvent.change(select, { target: { value: '12' } })
    fireEvent.change(select, { target: { value: '13' } })
    fireEvent.change(select, { target: { value: '21' } })
    expect(select.disabled).toBe(false)
    expect(document.activeElement).toBe(select)
    expect(select.value).toBe('21')
    expect(putAccountMapping).toHaveBeenCalledTimes(1)
    expect(putAccountMapping).toHaveBeenCalledWith(7, { mode: 'direct', account_id: 12 })
    answer(external(7, { mapping: { mode: 'direct', account_id: 12, invert_sign: false, holding_symbol: null, holding_less_loan: false, members: [] } }))
    await waitFor(() => expect(putAccountMapping).toHaveBeenCalledTimes(2))
    expect(vi.mocked(putAccountMapping).mock.calls[1]).toEqual([7, { mode: 'direct', account_id: 21 }])
    await waitFor(() => expect(select.value).toBe('21'))
    expect(document.activeElement).toBe(select)
  })

  it('saves nothing more when the latest choice is what the server already holds', async () => {
    followSaves()
    let answer: (saved: ReturnType<typeof external>) => void = () => {}
    vi.mocked(putAccountMapping).mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    mount()
    const select = await fills('Everyday Checking ··1234')
    fireEvent.change(select, { target: { value: '12' } })
    fireEvent.change(select, { target: { value: '13' } })
    fireEvent.change(select, { target: { value: '12' } })
    answer(external(7, { mapping: { mode: 'direct', account_id: 12, invert_sign: false, holding_symbol: null, holding_less_loan: false, members: [] } }))
    await waitFor(() => expect(select.value).toBe('12'))
    expect(putAccountMapping).toHaveBeenCalledTimes(1)
  })

  it('puts back the last value the server accepted when a later choice is refused, and ties the refusal to the select', async () => {
    followSaves()
    let answer: (saved: ReturnType<typeof external>) => void = () => {}
    vi.mocked(putAccountMapping)
      .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
      .mockRejectedValueOnce(new ApiError('Example Loan cannot be filled from a checking account.', 422))
    mount()
    const select = await fills('Everyday Checking ··1234')
    fireEvent.change(select, { target: { value: '12' } })
    fireEvent.change(select, { target: { value: '40' } })
    answer(external(7, { mapping: { mode: 'direct', account_id: 12, invert_sign: false, holding_symbol: null, holding_less_loan: false, members: [] } }))
    const refusal = await screen.findByText('Example Loan cannot be filled from a checking account.')
    await waitFor(() => expect(select.value).toBe('12'))
    expect(refusal.id).not.toBe('')
    expect(select.getAttribute('aria-describedby')).toBe(refusal.id)
    expect(select.getAttribute('aria-invalid')).toBe('true')
  })

  it('names the account in the sign box and in Edit split', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      connections: [login({ accounts: [
        { ...plan, mapping: { mode: 'split', account_id: null, invert_sign: false, holding_symbol: null, holding_less_loan: false, members: [
          { account_id: 33, kind: 'pre_tax' }, { account_id: 34, kind: 'employer_match' },
        ] } },
      ] })],
    }))
    mount()
    expect(await screen.findByRole('checkbox', { name: 'Example Plan Total stored as negative' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Edit split for Example Plan Total' })).toBeTruthy()
  })

  it('flips the stored sign of a linked account', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      connections: [login({ accounts: [external(7, { mapping: { mode: 'direct', account_id: 12, invert_sign: false, holding_symbol: null, holding_less_loan: false, members: [] } })] })],
    }))
    const saved = external(7, { mapping: { mode: 'direct', account_id: 12, invert_sign: true, holding_symbol: null, holding_less_loan: false, members: [] } })
    vi.mocked(putAccountMapping).mockResolvedValue(saved)
    mount()
    const box = await screen.findByRole('checkbox', { name: 'Everyday Checking ··1234 stored as negative' }) as HTMLInputElement
    vi.mocked(fetchConnections).mockResolvedValue(overview({ connections: [login({ accounts: [saved] })] }))
    expect(box.checked).toBe(false)
    fireEvent.click(box)
    await waitFor(() => expect(putAccountMapping).toHaveBeenCalledWith(7, { mode: 'direct', account_id: 12, invert_sign: true }))
    await waitFor(() => expect((screen.getByRole('checkbox', { name: 'Everyday Checking ··1234 stored as negative' }) as HTMLInputElement).checked).toBe(true))
  })

  it('hides the sign box for an account that fills nothing', async () => {
    mount()
    await fills('Everyday Checking ··1234')
    expect(screen.queryByRole('checkbox', { name: /stored as negative/ })).toBeNull()
  })
})

describe('Split across accounts (§11.2)', () => {
  const openSplit = async () => {
    fireEvent.change(await fills('Example Plan Total'), { target: { value: 'split' } })
    return screen.findByRole('button', { name: 'Save split' })
  }

  it('opens on two empty rows with the estimate sentence, and the select stays on what is stored', async () => {
    mount()
    await openSplit()
    expect(screen.getByText(/Each month’s split is an estimate: the plan total read from Example Plan Total/)).toBeTruthy()
    expect((screen.getByLabelText('Dashboard account, row 1') as HTMLSelectElement).value).toBe('')
    expect((screen.getByLabelText('Dashboard account, row 2') as HTMLSelectElement).value).toBe('')
    expect(screen.queryByLabelText('Dashboard account, row 3')).toBeNull()
    expect((await fills('Example Plan Total')).value).toBe('unmapped')
    const kinds = [...(screen.getByLabelText('What goes in, row 1') as HTMLSelectElement).options].map((o) => o.textContent)
    expect(kinds).toEqual([
      'Choose', 'Traditional contributions', 'Roth contributions', 'After-tax contributions', 'Employer match', 'No new money',
    ])
  })

  it('refuses fewer than two rows before sending', async () => {
    mount()
    await openSplit()
    fireEvent.click(screen.getByRole('button', { name: 'Remove row 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save split' }))
    expect(await screen.findByText('A split needs at least two accounts.')).toBeTruthy()
    expect(putAccountMapping).not.toHaveBeenCalled()
  })

  it('refuses an account named twice before sending', async () => {
    mount()
    await openSplit()
    for (const row of [1, 2]) {
      fireEvent.change(screen.getByLabelText(`Dashboard account, row ${row}`), { target: { value: '33' } })
      fireEvent.change(screen.getByLabelText(`What goes in, row ${row}`), { target: { value: 'pre_tax' } })
    }
    fireEvent.click(screen.getByRole('button', { name: 'Save split' }))
    expect(await screen.findByText('Each account can be named once.')).toBeTruthy()
    expect(putAccountMapping).not.toHaveBeenCalled()
  })

  it('sends the members and closes; a server refusal stays in the dialog', async () => {
    const saved = { ...plan, mapping: { mode: 'split' as const, account_id: null, invert_sign: false, holding_symbol: null, holding_less_loan: false, members: [
      { account_id: 33, kind: 'pre_tax' as const }, { account_id: 34, kind: 'employer_match' as const },
    ] } }
    vi.mocked(putAccountMapping)
      .mockRejectedValueOnce(new ApiError('Plan Match is already filled by another account.', 422))
      .mockResolvedValueOnce(saved)
    mount()
    await openSplit()
    vi.mocked(fetchConnections).mockResolvedValue(overview({ connections: [login({ accounts: [external(7), saved] })] }))
    fireEvent.click(screen.getByRole('button', { name: '+ Add an account' }))
    expect(screen.getByLabelText('Dashboard account, row 3')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove row 3' }))
    fireEvent.change(screen.getByLabelText('Dashboard account, row 1'), { target: { value: '33' } })
    fireEvent.change(screen.getByLabelText('What goes in, row 1'), { target: { value: 'pre_tax' } })
    fireEvent.change(screen.getByLabelText('Dashboard account, row 2'), { target: { value: '34' } })
    fireEvent.change(screen.getByLabelText('What goes in, row 2'), { target: { value: 'employer_match' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save split' }))
    expect(await screen.findByText('Plan Match is already filled by another account.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save split' }))
    await waitFor(() => expect(putAccountMapping).toHaveBeenCalledTimes(2))
    expect(vi.mocked(putAccountMapping).mock.calls[1]).toEqual([9, {
      mode: 'split',
      invert_sign: false,
      members: [{ account_id: 33, kind: 'pre_tax' }, { account_id: 34, kind: 'employer_match' }],
    }])
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save split' })).toBeNull())
    const row = document.querySelector('[data-external="9"]') as HTMLElement
    expect(within(row).getByText('Plan Traditional (Traditional contributions), Plan Match (Employer match)')).toBeTruthy()
  })

  const storedSplit = (members: { account_id: number; kind: 'pre_tax' | 'employer_match' }[]) => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      connections: [login({ accounts: [external(7), { ...plan, mapping: { mode: 'split', account_id: null, invert_sign: false, holding_symbol: null, holding_less_loan: false, members } }] })],
    }))
  }

  it('asks before throwing away rows the reader changed', async () => {
    mount()
    await openSplit()
    fireEvent.change(screen.getByLabelText('Dashboard account, row 1'), { target: { value: '33' } })
    fireEvent.keyDown(screen.getByLabelText('Dashboard account, row 1'), { key: 'Escape' })
    expect(screen.getByRole('alertdialog', { name: 'Discard your changes?' })).toBeTruthy()
  })

  it('keeps Cancel in the tab order, quiet, while the split saves', async () => {
    vi.mocked(putAccountMapping).mockReturnValue(new Promise(() => {}))
    mount()
    await openSplit()
    for (const [row, account, kind] of [[1, '33', 'pre_tax'], [2, '34', 'employer_match']] as const) {
      fireEvent.change(screen.getByLabelText(`Dashboard account, row ${row}`), { target: { value: account } })
      fireEvent.change(screen.getByLabelText(`What goes in, row ${row}`), { target: { value: kind } })
    }
    fireEvent.click(screen.getByRole('button', { name: 'Save split' }))
    const cancel = screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement
    await waitFor(() => expect(cancel.getAttribute('aria-disabled')).toBe('true'))
    expect(cancel.disabled).toBe(false)
  })

  it('says a stored member that is no longer offered needs choosing again, and keeps Save quiet until it is', async () => {
    // Account 30 is a derived parent now: a split may not name it.
    storedSplit([{ account_id: 33, kind: 'pre_tax' }, { account_id: 30, kind: 'employer_match' }])
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit split for Example Plan Total' }))
    const row2 = await screen.findByLabelText('Dashboard account, row 2') as HTMLSelectElement
    expect(row2.value).toBe('')
    expect(screen.getByText('Example Plan, saved on this row, can no longer be chosen. Choose another account.')).toBeTruthy()
    const save = screen.getByRole('button', { name: 'Save split' })
    expect(save.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(save)
    expect(putAccountMapping).not.toHaveBeenCalled()
    fireEvent.change(row2, { target: { value: '34' } })
    expect(save.getAttribute('aria-disabled')).toBeNull()
    expect(screen.queryByText(/can no longer be chosen/)).toBeNull()
  })

  it('asks before one account replaces a split, and puts the select back on no', async () => {
    storedSplit([{ account_id: 33, kind: 'pre_tax' }, { account_id: 34, kind: 'employer_match' }])
    vi.mocked(putAccountMapping).mockResolvedValue({ ...plan, mapping: { mode: 'direct', account_id: 21, invert_sign: false, holding_symbol: null, holding_less_loan: false, members: [] } })
    mount()
    const select = await fills('Example Plan Total')
    expect(select.value).toBe('split')
    fireEvent.change(select, { target: { value: '21' } })
    expect(await screen.findByText('Replace the split across 2 accounts?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByText('Replace the split across 2 accounts?')).toBeNull())
    await waitFor(() => expect(select.value).toBe('split'))
    expect(putAccountMapping).not.toHaveBeenCalled()
    fireEvent.change(select, { target: { value: '21' } })
    fireEvent.click(await screen.findByRole('button', { name: 'Replace the split' }))
    await waitFor(() => expect(putAccountMapping).toHaveBeenCalledWith(9, { mode: 'direct', account_id: 21 }))
  })

  it('offers only accounts a split may name', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      connections: [login({ accounts: [external(7, { mapping: { mode: 'direct', account_id: 12, invert_sign: false, holding_symbol: null, holding_less_loan: false, members: [] } }), plan] })],
    }))
    mount()
    await openSplit()
    const names = [...(screen.getByLabelText('Dashboard account, row 1') as HTMLSelectElement).options].map((o) => o.textContent)
    expect(names).toEqual(['Choose an account', 'Rainy Day Savings', 'Plan Traditional', 'Plan Match', 'Example Brokerage', 'Example Loan'])
  })
})

// Split by ESPP shares: one brokerage stock-plan account filling the ESPP row and the row that holds
// everything else, by the server's count of the unsold lots. Invented ticker and figures.
describe('Split by ESPP shares', () => {
  const SHARES = {
    symbol: 'ACME', read_on: '2027-01-01', units: '1400', price: '61.20', lot_units: '250', espp_units: '250',
    espp_value: '15300.00', rest_value: '74700.00', short: false,
  }
  const stock = external(11, {
    name: 'Example Stock Plan', mask: null, kind: 'investment', subtype: 'brokerage', last_balance: '90000.00', shares: SHARES,
  })
  const shareMembers = [{ account_id: 21, kind: 'espp' as const }, { account_id: 13, kind: 'rest' as const }]
  const shareSplit = (invert = false) => ({ mode: 'split' as const, account_id: null, invert_sign: invert, holding_symbol: null, holding_less_loan: false, members: shareMembers })
  /** A bank login and a brokerage login, the brokerage's stock-plan account as given. */
  const brokerage = (account = stock, extra: Partial<ReturnType<typeof overview>> = {}) =>
    overview({
      connections: [
        login({ accounts: [external(7)] }),
        login({ id: 2, provider: 'snaptrade', institution_name: 'Example Brokerage', accounts: [account] }),
      ],
      employer_ticker: 'ACME',
      ...extra,
    })
  const openShares = async () => {
    fireEvent.change(await fills('Example Stock Plan'), { target: { value: 'shares' } })
    return screen.findByRole('dialog', { name: 'Split by ESPP shares' })
  }
  const choose = (dialog: HTMLElement, espp: string, rest: string) => {
    fireEvent.change(within(dialog).getByLabelText('ESPP shares go to'), { target: { value: espp } })
    fireEvent.change(within(dialog).getByLabelText('Everything else goes to'), { target: { value: rest } })
  }

  it('is offered for a brokerage account and not for a bank account', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(brokerage())
    mount()
    const stockOptions = [...(await fills('Example Stock Plan')).options].map((option) => option.textContent)
    expect(stockOptions.slice(-3)).toEqual(['Split across accounts…', 'Split by ESPP shares…', 'Split by a holding…'])
    const bankOptions = [...(await fills('Everyday Checking ··1234')).options].map((option) => option.textContent)
    expect(bankOptions).not.toContain('Split by ESPP shares…')
    expect(bankOptions.at(-1)).toBe('Split across accounts…')
  })

  it('is offered and selected for a stored share split whatever the provider, and says what it holds', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      connections: [login({ accounts: [external(7), { ...stock, mapping: shareSplit() }] })],
      employer_ticker: 'ACME',
    }))
    mount()
    const select = await fills('Example Stock Plan')
    expect(select.value).toBe('shares')
    expect(select.selectedOptions[0].textContent).toBe('Split by ESPP shares')
    const names = [...select.options].map((option) => option.textContent)
    expect(names).toContain('Split across accounts…')
    expect(names.some((name) => /Split across 2 accounts/.test(name ?? ''))).toBe(false)
    expect(screen.getByText('Example Brokerage (ESPP shares), Rainy Day Savings (Everything else)')).toBeTruthy()
  })

  it('opens its own dialog, not the 401(k) one, and the select stays on what is stored', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(brokerage())
    mount()
    const dialog = await openShares()
    expect(within(dialog).queryByLabelText('Dashboard account, row 1')).toBeNull()
    expect(within(dialog).getByText(/^One total is read from Example Stock Plan\. Each month the dashboard counts your unsold ESPP lots/)).toBeTruthy()
    expect((within(dialog).getByLabelText('ESPP shares go to') as HTMLSelectElement).value).toBe('')
    expect((within(dialog).getByLabelText('Everything else goes to') as HTMLSelectElement).value).toBe('')
    const options = [...(within(dialog).getByLabelText('ESPP shares go to') as HTMLSelectElement).options].map((o) => o.textContent)
    expect(options).toEqual([
      'Choose an account', 'Everyday Checking', 'Rainy Day Savings', 'Plan Traditional', 'Plan Match', 'Example Brokerage', 'Example Loan',
    ])
    expect((await fills('Example Stock Plan')).value).toBe('unmapped')
  })

  it('sends the two members with the stored sign and closes', async () => {
    const directed = { ...stock, mapping: { mode: 'direct' as const, account_id: 21, invert_sign: true, holding_symbol: null, holding_less_loan: false, members: [] } }
    vi.mocked(fetchConnections).mockResolvedValue(brokerage(directed))
    const saved = { ...stock, mapping: shareSplit(true) }
    vi.mocked(putAccountMapping).mockResolvedValue(saved)
    mount()
    const dialog = await openShares()
    vi.mocked(fetchConnections).mockResolvedValue(brokerage(saved))
    choose(dialog, '21', '13')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save split' }))
    await waitFor(() => expect(putAccountMapping).toHaveBeenCalledWith(11, {
      mode: 'split',
      invert_sign: true,
      members: [{ account_id: 21, kind: 'espp' }, { account_id: 13, kind: 'rest' }],
    }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Split by ESPP shares' })).toBeNull())
    await waitFor(async () => expect((await fills('Example Stock Plan')).value).toBe('shares'))
  })

  it('refuses a missing account and the same account twice before sending', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(brokerage())
    mount()
    const dialog = await openShares()
    const save = within(dialog).getByRole('button', { name: 'Save split' })
    fireEvent.click(save)
    expect(await within(dialog).findByText('Choose an account for the ESPP shares.')).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText('ESPP shares go to'), { target: { value: '21' } })
    fireEvent.click(save)
    expect(await within(dialog).findByText('Choose an account for everything else.')).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText('Everything else goes to'), { target: { value: '21' } })
    fireEvent.click(save)
    expect(await within(dialog).findByText('The two accounts must be different.')).toBeTruthy()
    expect(within(dialog).getByRole('alert').textContent).toBe('The two accounts must be different.')
    expect(putAccountMapping).not.toHaveBeenCalled()
  })

  it('shows a server refusal as its own sentence and stays open', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(brokerage())
    vi.mocked(putAccountMapping).mockRejectedValue(
      new ApiError('Only a brokerage login reports its shares: Example Stock Plan cannot be split by ESPP shares.', 422),
    )
    mount()
    const dialog = await openShares()
    choose(dialog, '21', '13')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save split' }))
    expect(await within(dialog).findByText(
      'Only a brokerage login reports its shares: Example Stock Plan cannot be split by ESPP shares.',
    )).toBeTruthy()
    expect(screen.getByRole('dialog', { name: 'Split by ESPP shares' })).toBeTruthy()
  })

  it('shows the last reading’s arithmetic as the server sent it', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(brokerage())
    mount()
    const dialog = await openShares()
    expect(within(dialog).getByText(
      'Last read Jan 1, 2027: 1,400 ACME shares at $61.20. Unsold ESPP lots: 250 shares. ESPP account: $15,300.00. Everything else: $74,700.00.',
    )).toBeTruthy()
    expect(within(dialog).queryByText(/more shares than this account does/)).toBeNull()
  })

  it('warns when the lots hold more shares than the account, and links to the ESPP page', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(brokerage({
      ...stock,
      shares: { ...SHARES, units: '200', lot_units: '250', espp_units: '200', espp_value: '12240.00', rest_value: '77760.00', short: true },
    }))
    mount()
    const dialog = await openShares()
    const warning = within(dialog).getByText(/^Your unsold ESPP lots hold more shares than this account does\./)
    expect(warning.textContent).toBe(
      'Your unsold ESPP lots hold more shares than this account does. Check the lots on the ESPP page and mark any you sold; until they match, every share here counts as ESPP.',
    )
    expect(within(warning).getByRole('link', { name: 'ESPP page' }).getAttribute('href')).toBe('/espp')
  })

  it('says no share count has been read yet, and still saves', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(brokerage({ ...stock, shares: null }))
    vi.mocked(putAccountMapping).mockResolvedValue({ ...stock, shares: null, mapping: shareSplit() })
    mount()
    const dialog = await openShares()
    expect(within(dialog).getByText(
      'The last reading of this account came with no share count that can be used. It is read with the balances: choose Read balances now, or wait for the next daily read.',
    )).toBeTruthy()
    choose(dialog, '21', '13')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save split' }))
    await waitFor(() => expect(putAccountMapping).toHaveBeenCalledTimes(1))
  })

  it('asks for the ESPP ticker first, with Save quiet', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(brokerage(stock, { employer_ticker: null }))
    mount()
    const dialog = await openShares()
    const note = within(dialog).getByText(/^Set the ESPP ticker in/)
    expect(note.textContent).toBe('Set the ESPP ticker in Settings first: the split counts that stock’s shares.')
    expect(within(note).getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe('/settings?section=planning#plan-assumptions')
    choose(dialog, '21', '13')
    const save = within(dialog).getByRole('button', { name: 'Save split' }) as HTMLButtonElement
    expect(save.getAttribute('aria-disabled')).toBe('true')
    expect(save.disabled).toBe(false)
    fireEvent.click(save)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(putAccountMapping).not.toHaveBeenCalled()
    // Choices that could not be saved are nothing to lose: closing asks nothing.
    fireEvent.keyDown(within(dialog).getByLabelText('ESPP shares go to'), { key: 'Escape' })
    expect(screen.queryByRole('alertdialog', { name: 'Discard your changes?' })).toBeNull()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Split by ESPP shares' })).toBeNull())
  })

  it('asks before throwing away choices that could be saved', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(brokerage())
    mount()
    const dialog = await openShares()
    choose(dialog, '21', '13')
    fireEvent.keyDown(within(dialog).getByLabelText('ESPP shares go to'), { key: 'Escape' })
    expect(screen.getByRole('alertdialog', { name: 'Discard your changes?' })).toBeTruthy()
  })

  it('opens Edit split on the stored accounts of a share split', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(brokerage({ ...stock, mapping: shareSplit() }))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit split for Example Stock Plan' }))
    const dialog = await screen.findByRole('dialog', { name: 'Split by ESPP shares' })
    expect((within(dialog).getByLabelText('ESPP shares go to') as HTMLSelectElement).value).toBe('21')
    expect((within(dialog).getByLabelText('Everything else goes to') as HTMLSelectElement).value).toBe('13')
    expect(screen.queryByRole('dialog', { name: 'Split across accounts' })).toBeNull()
  })

  it('says a stored account that is no longer offered needs choosing again, and keeps Save quiet until it is', async () => {
    // Account 30 is a derived parent now: a split may not name it.
    vi.mocked(fetchConnections).mockResolvedValue(brokerage({
      ...stock, mapping: { ...shareSplit(), members: [{ account_id: 30, kind: 'espp' }, { account_id: 13, kind: 'rest' }] },
    }))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit split for Example Stock Plan' }))
    const dialog = await screen.findByRole('dialog', { name: 'Split by ESPP shares' })
    const espp = within(dialog).getByLabelText('ESPP shares go to') as HTMLSelectElement
    expect(espp.value).toBe('')
    expect(within(dialog).getByText('Example Plan, saved here, can no longer be chosen. Choose another account.')).toBeTruthy()
    const save = within(dialog).getByRole('button', { name: 'Save split' })
    expect(save.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(save)
    expect(putAccountMapping).not.toHaveBeenCalled()
    fireEvent.change(espp, { target: { value: '21' } })
    expect(save.getAttribute('aria-disabled')).toBeNull()
    expect(within(dialog).queryByText(/can no longer be chosen/)).toBeNull()
  })

  it('opens the 401(k) dialog on two empty rows from a stored share split', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(brokerage({ ...stock, mapping: shareSplit() }))
    mount()
    fireEvent.change(await fills('Example Stock Plan'), { target: { value: 'split' } })
    const dialog = await screen.findByRole('dialog', { name: 'Split across accounts' })
    expect((within(dialog).getByLabelText('Dashboard account, row 1') as HTMLSelectElement).value).toBe('')
    expect((within(dialog).getByLabelText('Dashboard account, row 2') as HTMLSelectElement).value).toBe('')
    expect((within(dialog).getByLabelText('What goes in, row 1') as HTMLSelectElement).value).toBe('')
    expect(within(dialog).queryByLabelText('Dashboard account, row 3')).toBeNull()
  })

  it('asks before one account replaces a share split, in its own words', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(brokerage({ ...stock, mapping: shareSplit() }))
    vi.mocked(putAccountMapping).mockResolvedValue({ ...stock, mapping: { mode: 'direct', account_id: 21, invert_sign: false, holding_symbol: null, holding_less_loan: false, members: [] } })
    mount()
    const select = await fills('Example Stock Plan')
    fireEvent.change(select, { target: { value: '21' } })
    expect(await screen.findByText('Replace the split by ESPP shares?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(select.value).toBe('shares'))
    expect(putAccountMapping).not.toHaveBeenCalled()
    fireEvent.change(select, { target: { value: '21' } })
    fireEvent.click(await screen.findByRole('button', { name: 'Replace the split' }))
    await waitFor(() => expect(putAccountMapping).toHaveBeenCalledWith(11, { mode: 'direct', account_id: 21 }))
  })

  it('flips the stored sign of a share split, keeping its members', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(brokerage({ ...stock, mapping: shareSplit() }))
    vi.mocked(putAccountMapping).mockResolvedValue({ ...stock, mapping: shareSplit(true) })
    mount()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Example Stock Plan stored as negative' }))
    await waitFor(() => expect(putAccountMapping).toHaveBeenCalledWith(11, { mode: 'split', invert_sign: true, members: shareMembers }))
  })
})
