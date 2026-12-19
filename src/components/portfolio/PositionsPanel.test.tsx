import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import type { PositionsOut } from '../../api/positions'
import { POSITIONS, SECURITIES, TAXABLE, TYPED, TYPED_SINGLE, group } from '../../testing/positionsFixtures'
import DetailPanelProvider from '../details/DetailPanelProvider'
import ToastProvider from '../ToastProvider'
import PositionsPanel from './PositionsPanel'

// Portfolio › Manage › Positions (2026-12-18 portfolio positions spec §10). Invented names and figures
// only. fireEvent, not user-event (not a devDependency here); no jest-dom: getBy* carries presence.

vi.mock('../../api/positions', () => ({
  fetchPositions: vi.fn(),
  patchPosition: vi.fn().mockResolvedValue({}),
  deletePosition: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('../../api/portfolio', () => ({
  createTransaction: vi.fn().mockResolvedValue({}),
  updateTransaction: vi.fn().mockResolvedValue({}),
  deleteTransaction: vi.fn().mockResolvedValue({ batchId: 'position-batch' }),
}))
vi.mock('../../api/lifecycle', () => ({ undoBatch: vi.fn().mockResolvedValue({}) }))

import { undoBatch } from '../../api/lifecycle'
import { createTransaction, deleteTransaction, updateTransaction } from '../../api/portfolio'
import { deletePosition, patchPosition } from '../../api/positions'

afterEach(cleanup)
beforeEach(() => vi.clearAllMocks())

type Props = ComponentProps<typeof PositionsPanel>

function renderPanel(props: Partial<Props> = {}) {
  const onChanged = vi.fn()
  const onShowTransactions = vi.fn()
  const view = (next: Partial<Props>) => (
    <MemoryRouter>
      <ToastProvider>
        <DetailPanelProvider>
        <PositionsPanel
          positions={POSITIONS}
          securities={SECURITIES}
          accounts={['Example Taxable', 'Example Typed']}
          primaryName="Pat"
          onChanged={onChanged}
          onShowTransactions={onShowTransactions}
          {...props}
          {...next}
        />
        </DetailPanelProvider>
      </ToastProvider>
    </MemoryRouter>
  )
  const utils = render(view({}))
  return { onChanged, onShowTransactions, rerender: (next: Partial<Props>) => utils.rerender(view(next)) }
}

const table = () => screen.getByRole('region', { name: 'Positions table' })
/** An account's row group. */
const account = (name: string) => table().querySelector<HTMLElement>(`tbody[data-account="${name}"]`)!
/** A line's row by its key. */
const line = (key: string) => table().querySelector<HTMLElement>(`tr[data-position-key="${key}"]`)!
const band = (name: string) => account(name).querySelector<HTMLElement>('tr.position-account-row')!

describe('the Positions table (spec §10.1)', () => {
  it('groups the lines by account in one table, each under a frozen heading row', () => {
    renderPanel()
    expect(screen.getByRole('heading', { name: /Positions/ })).toBeTruthy()
    const tables = table().querySelectorAll('table')
    expect(tables).toHaveLength(1)
    const bodies = [...tables[0].querySelectorAll('tbody')].map((body) => body.getAttribute('data-account'))
    expect(bodies).toEqual(['Example Awards', 'Example ESPP', 'Example Plan', 'Example Taxable', 'Example Typed'])
    for (const name of bodies) {
      const heading = account(name!).firstElementChild as HTMLElement
      expect(heading.className).toBe('position-account-row')
      expect(heading.querySelector('th')?.getAttribute('scope')).toBe('rowgroup')
    }
    expect([...table().querySelectorAll('thead th')].map((th) => th.textContent)).toEqual([
      'Ticker', 'Name', 'Shares', 'Avg cost', 'Cost basis', 'Last change', 'Actions',
    ])
    // The default cap: the list is long, unlike the ledger's small box.
    expect(table().closest('.trade-ledger')).toBeNull()
  })

  it('says each account’s status in words, with its count and one action', () => {
    renderPanel()
    const taxable = band('Example Taxable')
    expect(taxable.textContent).toContain('Example Taxable')
    expect(taxable.textContent).toMatch(/Up to date · Example Brokerage · read /)
    expect(taxable.textContent).toContain('2 holdings (1 left off) · cost $696.00')
    expect(taxable.querySelector('[data-tone="ok"] svg')).not.toBeNull()
    expect(within(taxable).getByRole('link', { name: 'Review the link that keeps Example Taxable up to date' }).getAttribute('href'))
      .toBe('/connections?portfolio=9')

    expect(band('Example ESPP').textContent).toContain('Up to date · ESPP lots')
    const plan = band('Example Plan')
    expect(plan.textContent).toContain('Last read')
    expect(plan.querySelector('[data-tone="warn"]')?.textContent).toMatch(/^Last read .+ · Example Brokerage$/)
    expect(band('Example Awards').querySelector('[data-tone="warn"]')?.textContent).toBe(
      'Paused · The books were restored from a snapshot. Review this link to start it again.',
    )

    const typed = band('Example Typed')
    expect(typed.textContent).toContain('Typed by you')
    expect(typed.querySelector('[data-tone="plain"] svg')).toBeNull()
    expect(within(typed).getByRole('link', { name: 'Link an account to keep Example Typed up to date' }).getAttribute('href'))
      .toBe('/connections')
  })

  it('puts a note row under a heading when there is something to say', () => {
    renderPanel()
    expect(account('Example Taxable').querySelector('.position-note-row')?.textContent).toBe(
      "CASHX, the account's cash position ($250.00), is left off the page.",
    )
    const plan = account('Example Plan').querySelector('.position-note-row')!
    expect(plan.textContent).toContain("The plan's funds have no public quote, so each is shown as the public fund it tracks.")
    expect(plan.textContent).toContain('Example Plan Fund Two has no public ticker of its own')
    expect(account('Example Typed').querySelector('.position-note-row')).toBeNull()
  })

  it('shows each linked line’s particulars under its figures', () => {
    renderPanel()
    const standIn = line('p20')
    expect(standIn.textContent).toContain('stands in for Example Plan Fund One (PLN1)')
    expect(standIn.textContent).toContain('100 plan units × $15.00')
    expect(standIn.textContent).toContain('÷ $50.00 a share')
    expect(standIn.textContent).toContain('cost carried in dollars')
    expect(standIn.textContent).toContain('Cost $1,300.00 → $1,350.00')
    const award = line('p31')
    expect(award.textContent).toContain('120 at Example Brokerage')
    expect(award.textContent).toContain('− 80 ESPP')
    expect(award.textContent).toContain('close on each vest day')
    expect(line('p30').textContent).toContain('average paid, from your lots')
    expect(line('p14').textContent).toContain('left off the page')
    expect(line('p14').className).toContain('is-left-off')
    // No ledger row, so no figures of its own: the line shows what it would hold.
    expect(line('p14').textContent).toContain('$40.00')
    expect(line('p14').textContent).toContain('$120.00')
    expect(line('p33').textContent).toContain('not listed by Example Brokerage since Dec 16, 2026')
    const own = line('p13')
    expect(own.textContent).toContain('priced from Example Brokerage until the price feed has it')
    expect(own.textContent).toContain('yours until Jan 1, 2027')
    expect(own.textContent).toContain('Example Brokerage: 12')
    expect(own.textContent).toContain('yours, kept')
    expect(own.textContent).toContain('Example Brokerage: $25.00')
  })

  it('follows the brokerage again from a line, then reloads', async () => {
    const { onChanged } = renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Follow Example Brokerage again for the ACMX share count in Example Taxable' }))
    await waitFor(() => expect(patchPosition).toHaveBeenCalledWith(13, { shares: { mode: 'follow' } }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(await screen.findByText('ACMX follows Example Brokerage again.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Follow Example Brokerage again for the ACMX average cost in Example Taxable' }))
    await waitFor(() => expect(patchPosition).toHaveBeenCalledWith(13, { cost: { mode: 'follow' } }))
  })

  it('leaves a holding off the page and puts one back', async () => {
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Leave ACMT in Example Taxable off the page' }))
    await waitFor(() => expect(patchPosition).toHaveBeenCalledWith(12, { left_off: true }))
    await screen.findByText('ACMT is left off the page.')
    fireEvent.click(screen.getByRole('button', { name: 'Put ACME in Example Taxable back on the page' }))
    await waitFor(() => expect(patchPosition).toHaveBeenCalledWith(14, { left_off: false }))
  })

  it('removes a holding the brokerage no longer lists, and only that one', async () => {
    const { onChanged } = renderPanel()
    expect(within(line('p12')).queryByRole('button', { name: /^Remove/ })).toBeNull()
    fireEvent.click(within(line('p33')).getByRole('button', { name: 'Remove ACMT from Example Awards' }))
    await waitFor(() => expect(deletePosition).toHaveBeenCalledWith(33))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(await screen.findByText('Removed ACMT from Example Awards.')).toBeTruthy()
  })

  it('says a busy read’s sentence and reloads nothing', async () => {
    vi.mocked(patchPosition).mockRejectedValueOnce(
      new ApiError('Balances are being read right now; try again in a minute.', 409, 'sync_busy'),
    )
    const { onChanged } = renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Leave ACMT in Example Taxable off the page' }))
    expect(await screen.findByText('Balances are being read right now; try again in a minute.')).toBeTruthy()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('finds by ticker, fund or name, filters by account and by source, and counts what it shows', () => {
    renderPanel()
    expect(screen.getByText('10 of 10 positions')).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search positions' }), { target: { value: 'pln1' } })
    expect([...table().querySelectorAll('tr[data-position-key]')].map((row) => row.getAttribute('data-position-key'))).toEqual(['p20'])
    expect(table().querySelectorAll('tbody')).toHaveLength(1)
    expect(screen.getByText('1 of 10 positions')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))

    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by source' }), { target: { value: 'typed' } })
    expect([...table().querySelectorAll('tbody')].map((body) => body.getAttribute('data-account'))).toEqual(['Example Typed'])
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by source' }), { target: { value: 'own' } })
    expect([...table().querySelectorAll('tr[data-position-key]')].map((row) => row.getAttribute('data-position-key'))).toEqual(['p13'])
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by source' }), { target: { value: 'linked' } })
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by account' }), { target: { value: 'Example Plan' } })
    expect([...table().querySelectorAll('tr[data-position-key]')].map((row) => row.getAttribute('data-position-key'))).toEqual(['p20', 'p21'])
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search positions' }), { target: { value: 'nothing like it' } })
    expect(screen.getByText('No positions match these filters.')).toBeTruthy()
  })

  it('says why the positions are missing, with a retry', () => {
    const { onChanged } = renderPanel({ positions: null, error: "Couldn't load the positions — the server had a problem (HTTP 500)" })
    expect(document.querySelector('.positions-card .error-banner')?.textContent).toContain("Couldn't load the positions")
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading the positions' }))
    expect(onChanged).toHaveBeenCalled()
    expect(screen.queryByRole('region', { name: 'Positions table' })).toBeNull()
    expect(screen.getByRole('button', { name: '+ Add position' })).toBeTruthy()
  })

  it('says there is nothing yet when no account holds anything', () => {
    renderPanel({ positions: { groups: [], changes: [] } })
    expect(screen.getByText(/No positions yet/)).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'What the last reads changed' })).toBeNull()
  })

  it('lists what the last reads changed under the table, newest first', () => {
    renderPanel()
    const card = screen.getByRole('heading', { name: 'What the last reads changed' }).closest('section')!
    expect(within(card).getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual([
      expect.stringContaining('Example TaxableACMTShares 10 → 12Example Brokerage reported'),
      expect.stringContaining('Your share count lapsed'),
      expect.stringContaining('Linked to Example Brokerage'),
    ])
    expect(screen.getByText(/nothing here needs confirming/)).toBeTruthy()
  })
})

describe('typed lines (spec §10.1)', () => {
  it('sends a line backed by dated trades to the Transactions tab', () => {
    const { onShowTransactions } = renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Open the ACMX trades in Example Typed on Transactions' }))
    expect(onShowTransactions).toHaveBeenCalled()
    expect(within(line('t5-8')).queryByRole('button', { name: /^Edit/ })).toBeNull()
  })

  it('edits a line backed by one undated buy as shares and an average cost', async () => {
    const { onChanged } = renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Edit ACMT in Example Typed' }))
    expect(screen.getByText('ACMT · Example Typed')).toBeTruthy()
    const shares = screen.getByRole('textbox', { name: 'Shares' }) as HTMLInputElement
    expect(shares.value).toBe('10')
    expect((screen.getByRole('textbox', { name: 'Average cost per share' }) as HTMLInputElement).value).toBe('20')
    expect(screen.queryByRole('combobox', { name: 'Security' })).toBeNull()
    fireEvent.change(shares, { target: { value: '12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(updateTransaction).toHaveBeenCalledWith(51, { shares: '12' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Shares' })).toBeNull())
  })

  it('folds the fees into a changed average cost', async () => {
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Edit ACMT in Example Typed' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Average cost per share' }), { target: { value: '21.5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(updateTransaction).toHaveBeenCalledWith(51, { shares: '10', price: '21.5', fees: null }))
  })

  it('adds a position as one undated buy, warning about a new account label', async () => {
    const { onChanged } = renderPanel()
    fireEvent.click(screen.getByRole('button', { name: '+ Add position' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add position' }))
    expect(screen.getByText('Choose a security and an account.').getAttribute('role')).toBe('alert')
    fireEvent.change(screen.getByRole('combobox', { name: 'Security' }), { target: { value: '8' } })
    const box = screen.getByRole('combobox', { name: 'Account' })
    fireEvent.change(box, { target: { value: 'Example New' } })
    expect(screen.getByText(/New account 'Example New' will be created and assigned to Pat/)).toBeTruthy()
    fireEvent.change(box, { target: { value: 'Example Typed' } })
    expect(screen.queryByText(/will be created/)).toBeNull()
    fireEvent.change(screen.getByRole('textbox', { name: 'Shares' }), { target: { value: '4' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Average cost per share' }), { target: { value: '30' } })
    expect(screen.getByText('Cost basis $120.00')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Add position' }))
    await waitFor(() =>
      expect(createTransaction).toHaveBeenCalledWith({
        security_id: 8, account: 'Example Typed', type: 'buy', txn_date: null, shares: '4', price: '30',
        fees: null, split_factor: null, notes: null,
      }),
    )
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
  })

  it('duplicates a typed line as a new one, seeded with its figures', async () => {
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate ACMT in Example Typed as new' }))
    expect((screen.getByRole('combobox', { name: 'Security' }) as HTMLSelectElement).value).toBe('7')
    expect((screen.getByRole('combobox', { name: 'Account' }) as HTMLInputElement).value).toBe('Example Typed')
    fireEvent.click(screen.getByRole('button', { name: 'Add position' }))
    await waitFor(() => expect(createTransaction).toHaveBeenCalledWith(expect.objectContaining({ security_id: 7, shares: '10', price: '20' })))
  })

  it('deletes a typed line with an Undo, as the ledger does', async () => {
    const only = { groups: [group({ ...TYPED, rows: [TYPED_SINGLE] })], changes: [] } satisfies PositionsOut
    const { onChanged } = renderPanel({ positions: only })
    fireEvent.click(screen.getByRole('button', { name: 'Delete ACMT in Example Typed' }))
    await waitFor(() => expect(deleteTransaction).toHaveBeenCalledWith(51))
    expect(await screen.findByText('Deleted the ACMT position in Example Typed')).toBeTruthy()
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(undoBatch).toHaveBeenCalledWith('position-batch'))
  })
})

describe('Edit position (spec §10.2)', () => {
  const open = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

  it('sets a share count of the reader’s, kept past the 1st', async () => {
    const { onChanged } = renderPanel()
    open('Edit ACMT in Example Taxable')
    expect(screen.getByText('ACMT · Example Taxable')).toBeTruthy()
    expect(screen.getByText(/Cost basis \$246\.00 · 12 shares at \$20\.50 average/)).toBeTruthy()
    const follow = screen.getByRole('radio', { name: /^Follow Example Brokerage 12$/ }) as HTMLInputElement
    expect(follow.checked).toBe(true)
    fireEvent.click(screen.getAllByRole('radio', { name: 'Use my own figure' })[0])
    fireEvent.change(screen.getByRole('textbox', { name: 'My share count' }), { target: { value: '15' } })
    expect(screen.getByText(/^Lasts until .+: the first read on or after the 1st goes back to following Example Brokerage\.$/)).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: /^Keep it after / }))
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patchPosition).toHaveBeenCalledWith(12, { shares: { mode: 'own', value: '15', keep: true } }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByText('ACMT · Example Taxable')).toBeNull())
  })

  it('opens on a figure that stands, and follows again from the dialog', async () => {
    renderPanel()
    open('Edit ACMX in Example Taxable')
    expect((screen.getByRole('textbox', { name: 'My share count' }) as HTMLInputElement).value).toBe('15')
    expect(within(screen.getByRole('group', { name: 'Shares' })).getByText('Lasts until Jan 1, 2027: the first read on or after the 1st goes back to following Example Brokerage.')).toBeTruthy()
    expect((screen.getByRole('textbox', { name: 'My average cost per share' }) as HTMLInputElement).value).toBe('30')
    fireEvent.click(screen.getByRole('radio', { name: /^Follow Example Brokerage \$25\.00$/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patchPosition).toHaveBeenCalledWith(13, { cost: { mode: 'follow' } }))
  })

  it('refuses a share count that is not above zero, and saves nothing', () => {
    renderPanel()
    open('Edit ACMT in Example Taxable')
    fireEvent.click(screen.getAllByRole('radio', { name: 'Use my own figure' })[0])
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(screen.getByText('Enter a share count above zero.').getAttribute('role')).toBe('alert')
    expect(patchPosition).not.toHaveBeenCalled()
  })

  it('refuses a share count too small to keep: it would be stored as none', () => {
    // A count is kept to six places, so less than one millionth of a share is no shares at all.
    renderPanel()
    open('Edit ACMT in Example Taxable')
    fireEvent.click(screen.getAllByRole('radio', { name: 'Use my own figure' })[0])
    fireEvent.change(screen.getByRole('textbox', { name: 'My share count' }), { target: { value: '0.0000001' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(screen.getByText('Enter a share count above zero.').getAttribute('role')).toBe('alert')
    expect(patchPosition).not.toHaveBeenCalled()
  })

  it('sets a carried cost as of today, and shows a plan fund as another ticker', async () => {
    renderPanel()
    open('Edit ACMX in Example Plan')
    expect(screen.getByRole('radio', { name: /^Carry my cost forward \$1,350\.00$/ })).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'My average cost per share' })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: 'Set the cost as of today' }))
    expect(screen.getByText('Becomes the figure of record and does not lapse: there is nothing else to follow.')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: 'Cost basis as of today' }), { target: { value: '1500' } })
    const shown = screen.getByRole('combobox', { name: 'Shown as' }) as HTMLSelectElement
    expect(shown.value).toBe('ACMX')
    expect([...shown.options].map((option) => option.textContent)).toEqual([
      'Itself, priced from each read', 'ACME · Acme Corp', 'ACMT · Acme Total Market', 'ACMX · Acme Extended Market',
    ])
    fireEvent.change(shown, { target: { value: 'ACMT' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() =>
      expect(patchPosition).toHaveBeenCalledWith(20, { cost: { mode: 'carried', value: '1500' }, shown_as: 'ACMT' }),
    )
  })

  it('asks a holding with no ticker what to show it as, and nothing else', async () => {
    renderPanel()
    open('Edit Example Plan Fund Two in Example Plan')
    expect(screen.getByText('Example Plan Fund Two is not on the page until you choose what to show it as.')).toBeTruthy()
    expect(screen.queryByRole('radio')).toBeNull()
    const shown = screen.getByRole('combobox', { name: 'Shown as' }) as HTMLSelectElement
    expect(shown.options[0].textContent).toBe('Choose a ticker')
    expect([...shown.options].some((option) => option.textContent === 'Itself, priced from each read')).toBe(false)
    fireEvent.change(shown, { target: { value: 'ACMX' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patchPosition).toHaveBeenCalledWith(21, { shown_as: 'ACMX' }))
  })

  it('follows the ESPP lots for shares and cost', () => {
    renderPanel()
    open('Edit ACME in Example ESPP')
    expect(screen.getByRole('radio', { name: /^Follow your ESPP lots 80$/ })).toBeTruthy()
    expect(screen.getByRole('radio', { name: /^Follow your ESPP lots \$42\.50$/ })).toBeTruthy()
  })

  it('gives award shares at no cost a figure of the reader’s that goes back to no cost', async () => {
    const awards = group({ account: 'Example Awards', rows: [{ ...POSITIONS.groups[0].rows[0], key: 'p32', position_id: 32, cost_source: 'none', avg_cost: '0.0000', cost_basis: '0.00', follows: { shares: '40.000000', avg_cost: '0.0000', cost: '0.00' } }] })
    renderPanel({ positions: { groups: [awards], changes: [] } })
    open('Edit ACME in Example Awards')
    expect(screen.getByRole('group', { name: 'Cost basis' })).toBeTruthy()
    expect((screen.getByRole('radio', { name: 'No cost' }) as HTMLInputElement).checked).toBe(true)
    fireEvent.click(screen.getAllByRole('radio', { name: 'Use my own figure' })[1])
    expect(screen.getByText(/goes back to no cost\.$/)).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: 'My average cost per share' }), { target: { value: '12.5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(patchPosition).toHaveBeenCalledWith(32, { cost: { mode: 'own', value: '12.5', keep: false } }))
  })

  it('leaves the holding off the page from the dialog’s foot', async () => {
    renderPanel()
    open('Edit ACMT in Example Taxable')
    fireEvent.click(screen.getByRole('button', { name: 'Leave this holding off the page' }))
    await waitFor(() => expect(patchPosition).toHaveBeenCalledWith(12, { left_off: true }))
  })

  it('puts a left-off holding back from the dialog’s foot', async () => {
    renderPanel()
    open('Edit ACME in Example Taxable')
    fireEvent.click(screen.getByRole('button', { name: 'Put it back on the page' }))
    await waitFor(() => expect(patchPosition).toHaveBeenCalledWith(14, { left_off: false }))
  })

  it('keeps the dialog open with the server’s sentence when a save is refused', async () => {
    vi.mocked(patchPosition).mockRejectedValueOnce(
      new ApiError('Balances are being read right now; try again in a minute.', 409, 'sync_busy'),
    )
    const { onChanged } = renderPanel()
    open('Edit ACMT in Example Taxable')
    fireEvent.click(screen.getByRole('button', { name: 'Leave this holding off the page' }))
    expect((await screen.findByText('Balances are being read right now; try again in a minute.')).getAttribute('role')).toBe('alert')
    expect(screen.getByText('ACMT · Example Taxable')).toBeTruthy()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('closes with nothing sent when nothing changed', () => {
    renderPanel()
    open('Edit ACMT in Example Taxable')
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(patchPosition).not.toHaveBeenCalled()
    expect(screen.queryByText('ACMT · Example Taxable')).toBeNull()
  })

  it('closes when its line goes in a reload', () => {
    const { rerender } = renderPanel()
    open('Edit ACMT in Example Taxable')
    rerender({ positions: { groups: [group({ ...TAXABLE, rows: TAXABLE.rows.filter((row) => row.key !== 'p12') })], changes: [] } })
    expect(screen.queryByText('ACMT · Example Taxable')).toBeNull()
  })
})

// Passed account headings stack at one offset (a table's sticky cells pin against the whole table), so
// the newest covers the rest; a Tab must never rest on something hidden under one (spec §10.1, the
// dividend month lines' rule). jsdom lays nothing out: the rects are drawn by hand.
describe('the frozen headings and the keyboard (spec §10.1)', () => {
  const rectAt = (top: number, height: number) =>
    ({ top, bottom: top + height, height, left: 0, right: 800, width: 800, x: 0, y: top, toJSON: () => ({}) }) as DOMRect

  function draw() {
    const box = table()
    box.style.setProperty('--table-head-h', '30px')
    box.getBoundingClientRect = () => rectAt(100, 400)
    box.scrollTop = 900
    return box
  }

  it('scrolls the box to an account’s start when a Tab lands on its covered heading', () => {
    renderPanel()
    const box = draw()
    // Example Plan's group began 70px above the band; Example Taxable's heading is pinned over its own.
    account('Example Plan').getBoundingClientRect = () => rectAt(60, 300)
    band('Example Plan').querySelector('th')!.getBoundingClientRect = () => rectAt(130, 40)
    band('Example Taxable').querySelector('th')!.getBoundingClientRect = () => rectAt(130, 40)
    act(() => screen.getByRole('searchbox', { name: 'Search positions' }).focus())
    fireEvent.keyDown(document, { key: 'Tab' })
    act(() => within(band('Example Plan')).getByRole('link').focus())
    expect(box.scrollTop).toBe(830)
  })

  it('brings a line out from under its heading when a Tab lands on it', () => {
    renderPanel()
    const box = draw()
    band('Example Taxable').querySelector('th')!.getBoundingClientRect = () => rectAt(130, 40)
    line('p12').getBoundingClientRect = () => rectAt(140, 30)
    act(() => screen.getByRole('searchbox', { name: 'Search positions' }).focus())
    fireEvent.keyDown(document, { key: 'Tab' })
    act(() => within(line('p12')).getByRole('button', { name: 'Edit ACMT in Example Taxable' }).focus())
    // The band ends at 100 + 30 + 40 = 170; the line began at 140.
    expect(box.scrollTop).toBe(870)
  })

  it('leaves the box alone when focus is handed back rather than walked to', () => {
    renderPanel()
    const box = draw()
    band('Example Taxable').querySelector('th')!.getBoundingClientRect = () => rectAt(130, 40)
    line('p12').getBoundingClientRect = () => rectAt(140, 30)
    fireEvent.pointerDown(document)
    act(() => within(line('p12')).getByRole('button', { name: 'Edit ACMT in Example Taxable' }).focus())
    expect(box.scrollTop).toBe(900)
  })
})
