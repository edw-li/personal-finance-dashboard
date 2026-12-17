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
vi.mock('../../../api/household', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/household')>()),
  fetchHousehold: vi.fn(),
}))
import { fetchConnections, putAccountMapping } from '../../../api/connections'
import { fetchHousehold } from '../../../api/household'
import { fetchAccounts } from '../../../api/netWorth'
import { ConfirmProvider } from '../../feedback/confirm'
import ToastProvider from '../../ToastProvider'
import ConnectionsCard from '../ConnectionsCard'
import { resetWarmForTests } from '../settingsPrefetch'
import { ACCOUNTS, PEOPLE, external, login, overview } from './fixtures.testing'

// "Fills" and the split dialog (2026-12-17 account connections spec §11.2, §10.3).

function mount() {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <ConfirmProvider>
          <ConnectionsCard />
        </ConfirmProvider>
      </ToastProvider>
    </MemoryRouter>,
  )
}

const plan = external(9, {
  name: 'Example Plan Total', mask: null, kind: 'investment', subtype: '401k', last_balance: '81234.10',
})
const fills = (name: string) => screen.findByRole('combobox', { name: `What ${name} fills` }) as Promise<HTMLSelectElement>

beforeEach(() => {
  resetWarmForTests()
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
    expect(screen.getByLabelText('Stored as negative')).toBeTruthy()
  })

  it('ignores and unmaps', async () => {
    vi.mocked(putAccountMapping).mockResolvedValue(external(7, { mapping: { mode: 'ignored', account_id: null, invert_sign: false, members: [] } }))
    mount()
    fireEvent.change(await fills('Everyday Checking ··1234'), { target: { value: 'ignored' } })
    await waitFor(() => expect(putAccountMapping).toHaveBeenCalledWith(7, { mode: 'ignored' }))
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

  it('flips the stored sign of a linked account', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      connections: [login({ accounts: [external(7, { mapping: { mode: 'direct', account_id: 12, invert_sign: false, members: [] } })] })],
    }))
    const saved = external(7, { mapping: { mode: 'direct', account_id: 12, invert_sign: true, members: [] } })
    vi.mocked(putAccountMapping).mockResolvedValue(saved)
    mount()
    const box = await screen.findByLabelText('Stored as negative') as HTMLInputElement
    vi.mocked(fetchConnections).mockResolvedValue(overview({ connections: [login({ accounts: [saved] })] }))
    expect(box.checked).toBe(false)
    fireEvent.click(box)
    await waitFor(() => expect(putAccountMapping).toHaveBeenCalledWith(7, { mode: 'direct', account_id: 12, invert_sign: true }))
    await waitFor(() => expect((screen.getByLabelText('Stored as negative') as HTMLInputElement).checked).toBe(true))
  })

  it('hides the sign box for an account that fills nothing', async () => {
    mount()
    await fills('Everyday Checking ··1234')
    expect(screen.queryByLabelText('Stored as negative')).toBeNull()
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
