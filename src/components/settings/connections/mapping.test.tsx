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
        { ...plan, mapping: { mode: 'split', account_id: null, invert_sign: false, members: [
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
    const saved = external(7, { mapping: { mode: 'direct', account_id: 12, invert_sign: false, members: [] } })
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
    vi.mocked(putAccountMapping).mockResolvedValue(external(7, { mapping: { mode: 'ignored', account_id: null, invert_sign: false, members: [] } }))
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
        mapping: { mode: 'direct', account_id: (body as { account_id: number }).account_id, invert_sign: false, members: [] },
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
    answer(external(7, { mapping: { mode: 'direct', account_id: 12, invert_sign: false, members: [] } }))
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
    answer(external(7, { mapping: { mode: 'direct', account_id: 12, invert_sign: false, members: [] } }))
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
    answer(external(7, { mapping: { mode: 'direct', account_id: 12, invert_sign: false, members: [] } }))
    const refusal = await screen.findByText('Example Loan cannot be filled from a checking account.')
    await waitFor(() => expect(select.value).toBe('12'))
    expect(refusal.id).not.toBe('')
    expect(select.getAttribute('aria-describedby')).toBe(refusal.id)
    expect(select.getAttribute('aria-invalid')).toBe('true')
  })

  it('names the account in the sign box and in Edit split', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      connections: [login({ accounts: [
        { ...plan, mapping: { mode: 'split', account_id: null, invert_sign: false, members: [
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
      connections: [login({ accounts: [external(7, { mapping: { mode: 'direct', account_id: 12, invert_sign: false, members: [] } })] })],
    }))
    const saved = external(7, { mapping: { mode: 'direct', account_id: 12, invert_sign: true, members: [] } })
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
    const saved = { ...plan, mapping: { mode: 'split' as const, account_id: null, invert_sign: false, members: [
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
      connections: [login({ accounts: [external(7), { ...plan, mapping: { mode: 'split', account_id: null, invert_sign: false, members } }] })],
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
    vi.mocked(putAccountMapping).mockResolvedValue({ ...plan, mapping: { mode: 'direct', account_id: 21, invert_sign: false, members: [] } })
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
      connections: [login({ accounts: [external(7, { mapping: { mode: 'direct', account_id: 12, invert_sign: false, members: [] } }), plan] })],
    }))
    mount()
    await openSplit()
    const names = [...(screen.getByLabelText('Dashboard account, row 1') as HTMLSelectElement).options].map((o) => o.textContent)
    expect(names).toEqual(['Choose an account', 'Rainy Day Savings', 'Plan Traditional', 'Plan Match', 'Example Brokerage', 'Example Loan'])
  })
})
