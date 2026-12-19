import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../api/client'

vi.mock('../../../api/connections', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/connections')>()),
  fetchConnections: vi.fn(),
  syncConnections: vi.fn(),
  previewPortfolioLink: vi.fn(),
  putPortfolioLink: vi.fn(),
  deletePortfolioLink: vi.fn(),
  putAccountMapping: vi.fn(),
}))
vi.mock('../../../api/portfolio', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/portfolio')>()),
  fetchPortfolioAccounts: vi.fn(),
  fetchSecurities: vi.fn(),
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
  deletePortfolioLink,
  fetchConnections,
  previewPortfolioLink,
  putPortfolioLink,
  syncConnections,
  type ConnectionAccountOut,
  type PortfolioLinkIn,
  type PortfolioLinkPreviewOut,
} from '../../../api/connections'
import { fetchHousehold } from '../../../api/household'
import { fetchAccounts } from '../../../api/netWorth'
import { fetchPortfolioAccounts, fetchSecurities } from '../../../api/portfolio'
import { clearSnapshots } from '../../../api/snapshotCache'
import ConnectionsPage from '../../../pages/ConnectionsPage'
import DetailPanelProvider from '../../details/DetailPanelProvider'
import { ConfirmProvider } from '../../feedback/confirm'
import ToastProvider from '../../ToastProvider'
import {
  ACCOUNTS,
  NOT_READY,
  PEOPLE,
  PORTFOLIO_ACCOUNTS,
  SECURITIES,
  external,
  login,
  overview,
  portfolioLink,
  preview,
  previewRow,
} from './fixtures.testing'

// The Portfolio column and its two dialogs (portfolio positions spec §9): which Portfolio account a
// brokerage account keeps up to date, the preview that shows what a link changes, and the way back.
// Invented institution, accounts, tickers and figures only.

/** Where the router is: the arrival param must be gone once it is read. */
function Location() {
  const location = useLocation()
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>
}

function mount(entry = '/connections') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ToastProvider>
        <ConfirmProvider>
          <DetailPanelProvider>
            <ConnectionsPage />
            <Location />
          </DetailPanelProvider>
        </ConfirmProvider>
      </ToastProvider>
    </MemoryRouter>,
  )
}

const individual = external(5, {
  name: 'Individual', mask: '1234', kind: 'investment', subtype: 'brokerage', last_balance: '300.00',
  portfolio_eligible: true, portfolio_holdings: 6,
})
const awardsAccount = external(6, {
  name: 'Awards', mask: null, kind: 'investment', subtype: 'brokerage', last_balance: '9000.00',
  portfolio_eligible: true, portfolio_holdings: 1,
  portfolio: portfolioLink({ account: 'Example ESPP', rest_account: 'Example Awards' }),
})
const checking = external(7)

/** A bank login, and a brokerage login with the two accounts as given. */
const page = (brokerageAccount: ConnectionAccountOut = individual, second: ConnectionAccountOut = awardsAccount) =>
  overview({
    employer_ticker: 'ACME',
    connections: [
      login({ accounts: [checking] }),
      login({ id: 2, provider: 'snaptrade', institution_name: 'Example Brokerage', accounts: [brokerageAccount, second] }),
    ],
  })

const portfolioSelect = (name = 'Individual ··1234') =>
  screen.findByRole('combobox', { name: `Which Portfolio account ${name} keeps up to date` }) as Promise<HTMLSelectElement>
const rowOf = (id: number) => document.querySelector(`tr[data-external="${id}"]`) as HTMLElement
const optionTexts = (select: HTMLSelectElement) => [...select.options].map((option) => option.textContent)
const linkDialog = (account = 'Example Taxable') => screen.findByRole('dialog', { name: `Keep ${account} up to date` })
const openLink = async (label = 'Example Taxable') => {
  fireEvent.change(await portfolioSelect(), { target: { value: `account:${label}` } })
  return linkDialog(label)
}
/** The body of each preview asked, in order. */
const previewBodies = () => vi.mocked(previewPortfolioLink).mock.calls.map((call) => call[1])
const lastPreviewBody = () => previewBodies().at(-1) as PortfolioLinkIn
const saveButton = (dialog: HTMLElement, label = 'Keep Example Taxable up to date') => within(dialog).getByRole('button', { name: label })

const FIRST_BODY: PortfolioLinkIn = { account: 'Example Taxable', rest_account: null, award_cost: 'close', positions: [], keep: null }

beforeEach(() => {
  clearSnapshots()
  vi.mocked(fetchConnections).mockResolvedValue(page())
  vi.mocked(fetchAccounts).mockResolvedValue(ACCOUNTS)
  vi.mocked(fetchHousehold).mockResolvedValue({ people: PEOPLE, marriage_date: null })
  vi.mocked(fetchPortfolioAccounts).mockResolvedValue(PORTFOLIO_ACCOUNTS)
  vi.mocked(fetchSecurities).mockResolvedValue(SECURITIES)
  vi.mocked(previewPortfolioLink).mockResolvedValue(preview())
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('The Portfolio column', () => {
  it('sits between Fills and Balance read, and shows a dash for an account that cannot keep Portfolio', async () => {
    mount()
    await portfolioSelect()
    const table = screen.getByRole('table', { name: 'Logins and their accounts' })
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
      'Linked account', 'Fills', 'Portfolio', 'Balance read', 'Last read',
    ])
    // The login's own row and its note row span all five columns.
    expect(table.querySelector('.connections-login-row > th')?.getAttribute('colspan')).toBe('5')
    const bank = rowOf(7)
    expect(within(bank).queryByRole('combobox', { name: /Which Portfolio account/ })).toBeNull()
    expect(bank.querySelector('td.connections-portfolio')?.textContent).toBe('Portfolio—')
    // Its small-screen label is hidden from the reader's tree, as Fills' is.
    expect(bank.querySelector('td.connections-portfolio .connections-phone-label')?.getAttribute('aria-hidden')).toBe('true')
  })

  it('offers the Portfolio accounts, one kept by another brokerage account shut and saying which', async () => {
    mount()
    const select = await portfolioSelect()
    await waitFor(() => expect(select.options.length).toBe(6))
    expect(select.value).toBe('none')
    expect(optionTexts(select)).toEqual([
      'Not on Portfolio',
      'Example Taxable',
      'Example Roth',
      'Example ESPP (kept by Awards)',
      'Example Awards (kept by Awards)',
      'New Portfolio account…',
    ])
    expect([...select.options].filter((option) => option.disabled).map((option) => option.value)).toEqual([
      'account:Example ESPP', 'account:Example Awards',
    ])
    // Unlinked, with holdings: how many are not on the page, and no Review.
    expect(within(rowOf(5)).getByText('6 holdings, not on the page')).toBeTruthy()
    expect(within(rowOf(5)).queryByRole('button', { name: /Review/ })).toBeNull()
  })

  it('shows a linked account’s choice, its Review and the stand-ins it shows', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(page({ ...individual, portfolio: portfolioLink({ stand_ins: ['ACMX'] }) }))
    mount()
    const select = await portfolioSelect()
    await waitFor(() => expect(select.value).toBe('account:Example Taxable'))
    expect(within(rowOf(5)).getByText('1 fund shown as ACMX')).toBeTruthy()
    fireEvent.click(within(rowOf(5)).getByRole('button', { name: 'Review the Portfolio link of Individual ··1234' }))
    expect(await linkDialog()).toBeTruthy()
    await waitFor(() => expect(previewPortfolioLink).toHaveBeenCalledTimes(1))
    expect(previewPortfolioLink).toHaveBeenCalledWith(5, FIRST_BODY)
  })

  it('shows an awards link as its pair, divided by the ESPP lots', async () => {
    mount()
    const select = await portfolioSelect('Awards')
    expect(select.value).toBe('pair')
    expect(select.selectedOptions[0].textContent).toBe('Example ESPP + Example Awards')
    expect(within(rowOf(6)).getByText('divided by your ESPP lots')).toBeTruthy()
  })

  it('says why a paused link is paused', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(page({
      ...individual,
      portfolio: portfolioLink({ status: 'paused', paused_reason: 'The books were restored from a snapshot. Review this link to start it again.' }),
    }))
    mount()
    await portfolioSelect()
    const note = within(rowOf(5)).getByText('The books were restored from a snapshot. Review this link to start it again.')
    expect(note.classList.contains('is-paused')).toBe(true)
  })

  it('opens the dialog on a choice and saves nothing on its own', async () => {
    mount()
    const select = await portfolioSelect()
    await waitFor(() => expect(select.options.length).toBe(6))
    fireEvent.change(select, { target: { value: 'account:Example Roth' } })
    expect(await linkDialog('Example Roth')).toBeTruthy()
    await waitFor(() => expect(previewPortfolioLink).toHaveBeenCalledTimes(1))
    expect(lastPreviewBody()).toEqual({ ...FIRST_BODY, account: 'Example Roth' })
    expect(putPortfolioLink).not.toHaveBeenCalled()
    // The select stays on what is stored until a save says otherwise.
    expect(select.value).toBe('none')
  })

  it('asks for a new account’s name, and previews once it is given', async () => {
    mount()
    const select = await portfolioSelect()
    await waitFor(() => expect(select.options.length).toBe(6))
    fireEvent.change(select, { target: { value: 'new' } })
    const dialog = await screen.findByRole('dialog', { name: 'Keep a new Portfolio account up to date' })
    expect(within(dialog).getByText('Name the new Portfolio account to see what changes.')).toBeTruthy()
    const name = within(dialog).getByRole('textbox', { name: 'New account’s name' })
    // Typing previews nothing: the name is sent once it is given.
    fireEvent.change(name, { target: { value: 'Example Joint' } })
    expect(previewPortfolioLink).not.toHaveBeenCalled()
    fireEvent.blur(name)
    await waitFor(() => expect(previewPortfolioLink).toHaveBeenCalledTimes(1))
    expect(lastPreviewBody()).toEqual({ ...FIRST_BODY, account: 'Example Joint' })
  })
})

describe('The link dialog', () => {
  it('previews a plain account: the lead, the tiles, the totals and the rows that change', async () => {
    vi.mocked(previewPortfolioLink).mockResolvedValue(preview({
      tiles: { same: 1, shares: 1, cost: 0, removed: 0, added: 0 },
      rows: [previewRow(), previewRow({ key: 'all:ACMX', symbol: 'ACMX', ticker: 'ACMX', name: 'Acme Index Fund', status: 'same' })],
      left_out: [{ symbol: 'CASHX', name: 'Core Money Market', value: '250.00' }],
    }))
    mount()
    const dialog = await openLink()
    expect(await within(dialog).findByText(/^From now on every read sets each holding in Example Taxable/)).toBeTruthy()
    expect(within(dialog).getByRole('list', { name: 'What changes' }).textContent).toBe(
      '1 stays as it is1 share count changes0 average costs change0 no longer held0 added',
    )
    expect(within(dialog).getByText('Cost basis $200.00 → $240.00')).toBeTruthy()
    expect(within(dialog).getByText('Value at today’s prices $250.00 → $300.00')).toBeTruthy()
    const table = within(dialog).getByRole('table', { name: 'Holdings that change' })
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
      'Holding', 'Shares now', 'Example Brokerage', 'Avg cost now', 'Example Brokerage', 'What happens',
    ])
    expect(within(table).getAllByRole('row').map((row) => row.textContent)).toEqual([
      'HoldingShares nowExample BrokerageAvg cost nowExample BrokerageWhat happens',
      'ACMTAcme Total Market1012$20.00$20.00Shares follow Example Brokerage',
    ])
    // The changes table scrolls in its own box rather than growing the dialog.
    expect(table.closest('.connections-link-changes')).not.toBeNull()
    // The holdings that already agree are behind one button.
    const show = within(dialog).getByRole('button', { name: 'Show them' })
    expect(within(dialog).getByText('1 holding already agrees and stays as it is.')).toBeTruthy()
    fireEvent.click(show)
    expect(within(table).getAllByRole('row')).toHaveLength(3)
    expect(within(dialog).getByText('CASHX, the account’s cash position ($250.00), is left off the page.')).toBeTruthy()
    // Not an awards account: no second account to choose, no stand-ins.
    expect(within(dialog).queryByRole('radio', { name: 'One account' })).toBeNull()
    expect(within(dialog).queryByRole('table', { name: 'Funds with no public quote' })).toBeNull()
  })

  it('offers the two accounts only when the preview has a division to offer', async () => {
    // Every brokerage reading counts the employer's stock, even at none. That count alone is no reason
    // to ask how the employer's shares are kept: the preview says when there is something to divide.
    const counted = { ...individual, shares: {
      symbol: 'ACME', read_on: '2026-12-18', units: '0', price: null, lot_units: '42.5', espp_units: '0',
      espp_value: '0.00', rest_value: '0.00', short: true,
    } }
    vi.mocked(fetchConnections).mockResolvedValue(page(counted))
    mount()
    const dialog = await openLink()
    await within(dialog).findByRole('list', { name: 'What changes' })
    expect(within(dialog).queryByRole('radio', { name: 'One account' })).toBeNull()
    expect(within(dialog).queryByRole('radio', { name: 'ESPP shares and award shares in two accounts' })).toBeNull()
  })

  it('saves with the body it last previewed, then closes and shows the account as linked', async () => {
    const saved = { ...individual, portfolio: portfolioLink() }
    vi.mocked(putPortfolioLink).mockResolvedValue(saved)
    mount()
    const dialog = await openLink()
    await within(dialog).findByText('Cost basis $200.00 → $240.00')
    vi.mocked(fetchConnections).mockResolvedValue(page(saved))
    fireEvent.click(saveButton(dialog))
    await waitFor(() => expect(putPortfolioLink).toHaveBeenCalledTimes(1))
    expect(vi.mocked(putPortfolioLink).mock.calls[0]).toEqual([5, lastPreviewBody()])
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Keep Example Taxable up to date' })).toBeNull())
    await waitFor(async () => expect((await portfolioSelect()).value).toBe('account:Example Taxable'))
  })

  it('keeps Save quiet while a newer choice is being previewed, and keeps only the newest answer', async () => {
    let answerFirst: (value: PortfolioLinkPreviewOut) => void = () => {}
    vi.mocked(previewPortfolioLink)
      .mockReturnValueOnce(new Promise((resolve) => { answerFirst = resolve }))
      .mockResolvedValueOnce(preview({ account: 'Example Roth', cost_after: '999.00' }))
    mount()
    const dialog = await openLink()
    await waitFor(() => expect(previewPortfolioLink).toHaveBeenCalledTimes(1))
    expect(saveButton(dialog).getAttribute('aria-disabled')).toBe('true')
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Portfolio account' }), { target: { value: 'account:Example Roth' } })
    await within(dialog).findByText('Cost basis $200.00 → $999.00')
    // The first answer lands late: it is not the newest, so nothing it says is shown.
    await act(async () => answerFirst(preview({ cost_after: '111.00' })))
    expect(within(dialog).queryByText('Cost basis $200.00 → $111.00')).toBeNull()
    expect(within(dialog).getByText('Cost basis $200.00 → $999.00')).toBeTruthy()
    vi.mocked(putPortfolioLink).mockResolvedValue({ ...individual, portfolio: portfolioLink({ account: 'Example Roth' }) })
    fireEvent.click(saveButton(dialog, 'Keep Example Roth up to date'))
    await waitFor(() => expect(putPortfolioLink).toHaveBeenCalledTimes(1))
    expect(vi.mocked(putPortfolioLink).mock.calls[0][1]).toEqual({ ...FIRST_BODY, account: 'Example Roth' })
  })

  it('names a linked account’s Portfolio account and offers no other: a link is not moved in place', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(page({ ...individual, portfolio: portfolioLink() }))
    mount()
    await portfolioSelect()
    fireEvent.click(within(rowOf(5)).getByRole('button', { name: 'Review the Portfolio link of Individual ··1234' }))
    const dialog = await linkDialog()
    await within(dialog).findByRole('list', { name: 'What changes' })
    expect(within(dialog).queryByRole('combobox', { name: 'Portfolio account' })).toBeNull()
    expect(within(dialog).getByText(
      'To keep a different Portfolio account up to date, choose Not on Portfolio first, then link it again.',
    )).toBeTruthy()
    expect(lastPreviewBody()).toEqual(FIRST_BODY)
  })

  it('opens a linked account’s own link when another account is chosen in the cell, and says how to change it', async () => {
    // The server refuses to move a link: the rows it wrote would be left behind as typed rows and
    // every holding counted twice. So the dialog never asks for it.
    vi.mocked(fetchConnections).mockResolvedValue(page({ ...individual, portfolio: portfolioLink() }))
    mount()
    const select = await portfolioSelect()
    await waitFor(() => expect(select.value).toBe('account:Example Taxable'))
    fireEvent.change(select, { target: { value: 'account:Example Roth' } })
    const dialog = await linkDialog('Example Taxable')
    await within(dialog).findByRole('list', { name: 'What changes' })
    expect(within(dialog).getByText(
      'Individual ··1234 already keeps Example Taxable up to date. To keep Example Roth up to date instead, choose Not on Portfolio first, then link it again.',
    )).toBeTruthy()
    expect(previewBodies()).toEqual([FIRST_BODY])
    expect(select.value).toBe('account:Example Taxable')
  })

  it('does the same for a new account chosen on a linked one, and for an awards link’s two accounts', async () => {
    vi.mocked(previewPortfolioLink).mockResolvedValue(preview({
      account: 'Example ESPP', rest_account: 'Example Awards', linked: true,
      awards: { ticker: 'ACME', held: '100', lot_units: '42.5', lots: [], deposits_read: true },
    }))
    mount()
    const select = await portfolioSelect('Awards')
    fireEvent.change(select, { target: { value: 'new' } })
    const dialog = await linkDialog('Example ESPP')
    await within(dialog).findByRole('list', { name: 'What changes' })
    expect(within(dialog).getByText(
      'Awards already keeps Example ESPP and Example Awards up to date. To keep a new Portfolio account up to date instead, choose Not on Portfolio first, then link it again.',
    )).toBeTruthy()
    // Neither the accounts nor how the employer's shares are divided can be changed here.
    expect(within(dialog).queryByRole('combobox', { name: 'Portfolio account' })).toBeNull()
    expect(within(dialog).queryByRole('combobox', { name: 'Award shares go to' })).toBeNull()
    expect(within(dialog).queryByRole('radio', { name: 'One account' })).toBeNull()
    expect(lastPreviewBody()).toEqual({ ...FIRST_BODY, account: 'Example ESPP', rest_account: 'Example Awards' })
  })

  it('says a refused choice inline and stays open, with Save quiet', async () => {
    vi.mocked(previewPortfolioLink).mockRejectedValue(new ApiError('Example Taxable is kept by another brokerage account.', 422))
    mount()
    const dialog = await openLink()
    const alert = await within(dialog).findByRole('alert')
    expect(alert.textContent).toBe('Example Taxable is kept by another brokerage account.')
    expect(saveButton(dialog).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(saveButton(dialog))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(putPortfolioLink).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Keep Example Taxable up to date' })).toBeTruthy()
  })

  it('says why it is not ready, reads balances now, and previews again', async () => {
    vi.mocked(previewPortfolioLink).mockResolvedValueOnce(NOT_READY)
    vi.mocked(syncConnections).mockResolvedValue({
      at: '2026-12-18T14:00:00+00:00', trigger: 'manual', ok: true, duration_ms: 10,
      connections: [], month: null, spending: null, error: null,
    })
    mount()
    const dialog = await openLink()
    expect(await within(dialog).findByText('Read balances now first: this account’s holdings have not been read since the update.')).toBeTruthy()
    expect(saveButton(dialog).getAttribute('aria-disabled')).toBe('true')
    expect(within(dialog).queryByRole('list', { name: 'What changes' })).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Read balances now' }))
    await waitFor(() => expect(syncConnections).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(previewPortfolioLink).toHaveBeenCalledTimes(2))
    expect(await within(dialog).findByRole('list', { name: 'What changes' })).toBeTruthy()
    expect(previewBodies()[1]).toEqual(FIRST_BODY)
    expect(saveButton(dialog).getAttribute('aria-disabled')).toBeNull()
  })

  it('sends a kept row’s tick, and saves with it', async () => {
    const removed = previewRow({
      key: 'all:ACMX', symbol: 'ACMX', ticker: 'ACMX', name: 'Acme Index Fund', security_id: 8, status: 'removed',
      after: null, realized: '35.10',
    })
    vi.mocked(previewPortfolioLink).mockImplementation(async (_id, body) =>
      preview({ rows: [previewRow(), { ...removed, kept: (body.keep ?? []).some((kept) => kept.security_id === 8) }] }),
    )
    vi.mocked(putPortfolioLink).mockResolvedValue({ ...individual, portfolio: portfolioLink() })
    mount()
    const dialog = await openLink()
    const tick = (await within(dialog).findByRole('checkbox', { name: 'Keep ACMX as a typed row' })) as HTMLInputElement
    expect(tick.checked).toBe(false)
    expect(within(dialog).getByText('Removed: no longer held. Its realized gain of $35.10 stops showing')).toBeTruthy()
    fireEvent.click(tick)
    await waitFor(() => expect(previewPortfolioLink).toHaveBeenCalledTimes(2))
    expect(lastPreviewBody().keep).toEqual([{ account: 'Example Taxable', security_id: 8 }])
    await within(dialog).findByText('Kept as a typed row')
    expect(tick.checked).toBe(true)
    fireEvent.click(saveButton(dialog))
    await waitFor(() => expect(putPortfolioLink).toHaveBeenCalledTimes(1))
    expect(vi.mocked(putPortfolioLink).mock.calls[0][1]).toEqual({ ...FIRST_BODY, keep: [{ account: 'Example Taxable', security_id: 8 }] })
  })

  it('shows the stand-ins: a fund shown as a public ticker, its cost typed once and sent on leaving the box', async () => {
    const standIn = previewRow({
      key: 'all:PLN1', symbol: 'PLN1', name: 'Plan Fund One', ticker: 'ACMX', security_id: 8, public: false, status: 'added',
      before: null, after: { shares: '15', avg_cost: '100.0000', cost: '1500.00' }, cost_source: 'carried',
      stand_in: { units: '30', price: '50.00', value: '1500.00', quote: '100.00', suggested: true },
      carried: { before: '1200.00', added: '300.00', estimate: true, parts: [] },
    })
    vi.mocked(previewPortfolioLink).mockResolvedValue(preview({ rows: [standIn], dividends_removed: 2 }))
    mount()
    const dialog = await openLink()
    const table = await within(dialog).findByRole('table', { name: 'Funds with no public quote' })
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
      'Fund', 'Units (at price)', 'Shown as', 'Shares, now → after', 'Cost basis',
    ])
    const shownAs = within(table).getByRole('combobox', { name: 'Show PLN1 as' }) as HTMLSelectElement
    expect(shownAs.value).toBe('ACMX')
    expect(optionTexts(shownAs)).toEqual([
      'Itself, priced from each read', 'ACME · Acme Corp', 'ACMT · Acme Total Market', 'ACMX · Acme Index Fund',
    ])
    expect(within(table).getByText('30 at $50.00')).toBeTruthy()
    expect(within(table).getByText('suggested')).toBeTruthy()
    expect(within(table).getByText('— → 15')).toBeTruthy()
    expect(within(table).getByText('$1,200.00 typed + $300.00 since, an estimate')).toBeTruthy()
    expect(within(dialog).getByText(/^Cost is kept in dollars/)).toBeTruthy()
    expect(within(dialog).getByText('Dividends are not recorded on a stand-in; the 2 already recorded are removed.')).toBeTruthy()

    fireEvent.change(shownAs, { target: { value: 'ACMT' } })
    await waitFor(() => expect(previewPortfolioLink).toHaveBeenCalledTimes(2))
    expect(lastPreviewBody().positions).toEqual([{ part: 'all', symbol: 'PLN1', shown_as: 'ACMT' }])

    const cost = within(table).getByRole('textbox', { name: 'Cost basis of PLN1' }) as HTMLInputElement
    expect(cost.value).toBe('1500.00')
    fireEvent.change(cost, { target: { value: '1450' } })
    fireEvent.change(cost, { target: { value: '1450.5' } })
    expect(previewPortfolioLink).toHaveBeenCalledTimes(2)
    fireEvent.blur(cost)
    await waitFor(() => expect(previewPortfolioLink).toHaveBeenCalledTimes(3))
    expect(lastPreviewBody().positions).toEqual([{ part: 'all', symbol: 'PLN1', shown_as: 'ACMT', cost: '1450.5' }])
  })

  it('divides an awards account: two accounts, the ESPP lots, and the award shares’ cost', async () => {
    const awardsPreview = (body: PortfolioLinkIn) => preview({
      account: 'Example ESPP',
      rest_account: body.rest_account ?? null,
      award_cost: body.award_cost ?? 'close',
      awards: {
        ticker: 'ACME', held: '120', lot_units: '42.5', deposits_read: true,
        lots: [{ purchase_date: '2026-06-30', units: '42.5', price: '80.00', cost: '3400.00' }],
      },
      rows: [
        previewRow({
          key: 'espp:ACME', part: 'espp', account: 'Example ESPP', symbol: 'ACME', ticker: 'ACME', name: 'Acme Corp',
          status: 'cost', cost_source: 'lots', before: { shares: '42.5', avg_cost: '70.0000', cost: '2975.00' },
          after: { shares: '42.5', avg_cost: '80.0000', cost: '3400.00' },
        }),
        previewRow({
          key: 'rest:ACME', part: 'rest', account: 'Example Awards', symbol: 'ACME', ticker: 'ACME', name: 'Acme Corp',
          status: 'added', cost_source: body.award_cost === 'none' ? 'none' : 'carried', before: null,
          after: { shares: '77.5', avg_cost: '90.0000', cost: '6975.00' },
          carried: body.award_cost === 'none'
            ? null
            : { before: null, added: '6975.00', estimate: false, parts: [{ on: '2026-12-09', units: '77.5', of: '80', close: '90.00', cost: '6975.00' }] },
        }),
      ],
    })
    const unlinked = { ...awardsAccount, portfolio: null, shares: {
      symbol: 'ACME', read_on: '2026-12-18', units: '120', price: '95.00', lot_units: '42.5', espp_units: '42.5',
      espp_value: '4037.50', rest_value: '7362.50', short: false,
    } }
    vi.mocked(fetchConnections).mockResolvedValue(page(individual, unlinked))
    vi.mocked(previewPortfolioLink).mockImplementation(async (_id, body) => awardsPreview(body))
    mount()
    const select = await portfolioSelect('Awards')
    await waitFor(() => expect(select.options.length).toBe(6))
    fireEvent.change(select, { target: { value: 'account:Example ESPP' } })
    const dialog = await linkDialog('Example ESPP')
    await within(dialog).findByRole('list', { name: 'What changes' })
    fireEvent.click(within(dialog).getByRole('radio', { name: 'ESPP shares and award shares in two accounts' }))
    const second = within(dialog).getByRole('combobox', { name: 'Award shares go to' })
    // Nothing is previewed until the second account is chosen.
    expect(previewPortfolioLink).toHaveBeenCalledTimes(1)
    fireEvent.change(second, { target: { value: 'account:Example Awards' } })
    await waitFor(() => expect(previewPortfolioLink).toHaveBeenCalledTimes(2))
    expect(lastPreviewBody()).toEqual({ account: 'Example ESPP', rest_account: 'Example Awards', award_cost: 'close', positions: [], keep: null })
    expect(saveButton(dialog, 'Keep both up to date')).toBeTruthy()

    const espp = within(dialog).getByRole('region', { name: 'ESPP shares' })
    expect(within(espp).getByText('On the page now: 42.5 shares at $70.00. After: 42.5 shares at $80.00.')).toBeTruthy()
    expect(within(espp).getByRole('table', { name: 'ESPP lots still held' })).toBeTruthy()
    expect(within(espp).getByText('The average cost is what the ESPP page shows as average paid.')).toBeTruthy()
    const award = within(dialog).getByRole('region', { name: 'Award shares' })
    expect(within(award).getByText('120 held − 42.5 ESPP')).toBeTruthy()
    const close = within(award).getByRole('radio', { name: 'The close on the day each vests' }) as HTMLInputElement
    expect(close.checked).toBe(true)
    expect(within(award).getByText('Dec 9, 2026: 77.5 of 80 at $90.00 = $6,975.00')).toBeTruthy()
    const cost = within(award).getByRole('textbox', { name: 'Cost basis of ACME' })
    fireEvent.change(cost, { target: { value: '7000' } })
    fireEvent.blur(cost)
    await waitFor(() => expect(previewPortfolioLink).toHaveBeenCalledTimes(3))
    expect(lastPreviewBody().positions).toEqual([{ part: 'rest', symbol: 'ACME', cost: '7000' }])
    fireEvent.click(within(award).getByRole('radio', { name: 'No cost' }))
    await waitFor(() => expect(previewPortfolioLink).toHaveBeenCalledTimes(4))
    expect(lastPreviewBody().award_cost).toBe('none')
    // No cost has no figure to set: the cost typed for the award shares goes with the choice, or the
    // server would refuse a cost for shares that carry none and the box to take it back is gone.
    expect(lastPreviewBody().positions).toEqual([])
    expect(await within(award).findByText(/^A what-if sale on Taxes averages cost across accounts/)).toBeTruthy()
    expect(within(award).queryByRole('textbox', { name: 'Cost basis of ACME' })).toBeNull()
  })
})

describe('The unlink dialog', () => {
  const linked = { ...individual, portfolio: portfolioLink() }

  it.each([
    ['keep', 'Keep the rows as typed rows'],
    ['restore', 'Put back the rows from before the link'],
  ] as const)('stops keeping the account up to date, rows=%s', async (rows, choice) => {
    vi.mocked(fetchConnections).mockResolvedValue(page(linked))
    vi.mocked(deletePortfolioLink).mockResolvedValue(individual)
    mount()
    const select = await portfolioSelect()
    await waitFor(() => expect(select.value).toBe('account:Example Taxable'))
    fireEvent.change(select, { target: { value: 'none' } })
    const dialog = await screen.findByRole('dialog', { name: 'Stop keeping Example Taxable up to date?' })
    const keep = within(dialog).getByRole('radio', { name: 'Keep the rows as typed rows' }) as HTMLInputElement
    expect(keep.checked).toBe(true)
    fireEvent.click(within(dialog).getByRole('radio', { name: choice }))
    vi.mocked(fetchConnections).mockResolvedValue(page(individual))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop keeping it up to date' }))
    await waitFor(() => expect(deletePortfolioLink).toHaveBeenCalledWith(5, rows))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stop keeping Example Taxable up to date?' })).toBeNull())
    await waitFor(async () => expect((await portfolioSelect()).value).toBe('none'))
    expect(previewPortfolioLink).not.toHaveBeenCalled()
  })

  it('says a refusal and stays open', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(page(linked))
    vi.mocked(deletePortfolioLink).mockRejectedValue(new ApiError('A read is running; try again in a minute.', 409, 'sync_busy'))
    mount()
    const select = await portfolioSelect()
    await waitFor(() => expect(select.value).toBe('account:Example Taxable'))
    fireEvent.change(select, { target: { value: 'none' } })
    const dialog = await screen.findByRole('dialog', { name: 'Stop keeping Example Taxable up to date?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop keeping it up to date' }))
    expect((await within(dialog).findByRole('alert')).textContent).toBe('A read is running; try again in a minute.')
  })
})

describe('Arriving with ?portfolio=', () => {
  it('opens that account’s link dialog and takes the param out of the address', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(page({ ...individual, portfolio: portfolioLink() }))
    mount('/connections?portfolio=5')
    expect(await linkDialog()).toBeTruthy()
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/connections'))
    await waitFor(() => expect(previewPortfolioLink).toHaveBeenCalledWith(5, FIRST_BODY))
  })

  it('drops an id no eligible account has, opening nothing', async () => {
    mount('/connections?portfolio=7')
    await portfolioSelect()
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/connections'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
