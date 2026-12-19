import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode, Suspense } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'

vi.mock('../api/connections', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/connections')>()),
  fetchConnections: vi.fn(),
  syncConnections: vi.fn(),
  putConnectionSettings: vi.fn(),
  putAccountRule: vi.fn(),
  deleteAccountRule: vi.fn(),
  patchConnection: vi.fn(),
  removeConnection: vi.fn(),
  putAccountMapping: vi.fn(),
  createPlaidLinkToken: vi.fn(),
  exchangePlaidToken: vi.fn(),
  snaptradePortal: vi.fn(),
  reconcileSnaptrade: vi.fn(),
  refreshConnection: vi.fn(),
}))
vi.mock('../api/netWorth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/netWorth')>()),
  fetchAccounts: vi.fn(),
}))
vi.mock('../api/spendingFeed', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/spendingFeed')>()),
  fetchSpendingFeed: vi.fn(),
  putSpendingAccount: vi.fn(),
}))
vi.mock('../api/spending', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/spending')>()),
  fetchCategories: vi.fn(),
}))
vi.mock('../api/household', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/household')>()),
  fetchHousehold: vi.fn(),
}))
import {
  deleteAccountRule,
  fetchConnections,
  patchConnection,
  putAccountRule,
  putConnectionSettings,
  reconcileSnaptrade,
  removeConnection,
  syncConnections,
} from '../api/connections'
import { fetchHousehold } from '../api/household'
import { fetchCategories } from '../api/spending'
import { fetchSpendingFeed, putSpendingAccount } from '../api/spendingFeed'
import { fetchAccounts } from '../api/netWorth'
import { clearSnapshots, getSnapshot } from '../api/snapshotCache'
import DetailPanelProvider from '../components/details/DetailPanelProvider'
import { ConfirmProvider } from '../components/feedback/confirm'
import { ACCOUNTS, COVERAGE, PEOPLE, external, login, overview } from '../components/settings/connections/fixtures.testing'
import { markReturning } from '../components/settings/connections/returning'
import { CATEGORIES, feedAccount, spending } from '../components/settings/connections/spending/spendingFixtures.testing'
import { CONNECTIONS_ATTENTION_SNAPSHOT } from '../components/shell/navTasks'
import ToastProvider from '../components/ToastProvider'
import { setServerToday } from '../utils/productToday'
import ConnectionsPage from './ConnectionsPage'

// The Connections page (2026-12-17 spec §11) in each state, from a stubbed GET /connections.
// Invented institutions and figures only.

const at = (y: number, m: number, d: number, h = 6, min = 0) => new Date(y, m - 1, d, h, min).toISOString()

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

const page = () => document.querySelector('.connections-page') as HTMLElement

beforeEach(() => {
  clearSnapshots()
  sessionStorage.clear()
  vi.mocked(fetchConnections).mockResolvedValue(overview())
  vi.mocked(fetchAccounts).mockResolvedValue(ACCOUNTS)
  vi.mocked(fetchHousehold).mockResolvedValue({ people: PEOPLE, marriage_date: null })
  vi.mocked(fetchSpendingFeed).mockResolvedValue(spending())
  vi.mocked(fetchCategories).mockResolvedValue(CATEGORIES)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  clearSnapshots()
})

describe('ConnectionsPage — the title row and the sentence under it (§11.1)', () => {
  it('says how many accounts update on their own, and when the last and next reads are', async () => {
    setServerToday('2027-01-01')
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      last_run: { at: at(2027, 1, 1), trigger: 'scheduled', ok: true, duration_ms: 800, connections: [], month: null, spending: null, error: null },
      next_run_at: at(2027, 1, 2),
    }))
    mount()
    const summary = await screen.findByRole('navigation', { name: 'Connections summary' })
    const header = summary.closest('.page-frame-subheader') as HTMLElement
    expect(header.textContent).toContain('Last read today at 6:00 AM')
    expect(header.textContent).toContain('Next read tomorrow at 6:00 AM')
    expect(within(summary).getByRole('link', { name: '4 of 6 accounts update on their own' }).getAttribute('href')).toBe('#coverage')
    expect(screen.getByRole('heading', { level: 1, name: 'Connections' })).toBeTruthy()
  })

  it('handles no reads, an idle scheduler and an empty roster without a non-finite ring', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      counts: { accounts: 0, synced: 0, estimated: 0, rule: 0, manual: 0 },
      coverage: [], connections: [], scheduler_running: false, next_run_at: at(2027, 1, 1),
    }))
    mount()
    const summary = await screen.findByRole('navigation', { name: 'Connections summary' })
    expect(screen.getByText('Not read yet')).toBeTruthy()
    expect(screen.getByText('No daily read is scheduled')).toBeTruthy()
    expect(summary.querySelector('circle[stroke-dasharray]')?.getAttribute('stroke-dasharray')).toBe('0 100')
    expect(within(summary).getByText('No active balances to update')).toBeTruthy()
    expect(screen.getByText('No active accounts yet.')).toBeTruthy()
    expect(screen.queryByRole('table', { name: 'How each account updates' })).toBeNull()
  })

  it('distinguishes a single account, an inactive feed and a paused schedule', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      counts: { accounts: 1, synced: 1, estimated: 0, rule: 0, manual: 0 },
      auto_record: false, auto_record_spending: false,
    }))
    vi.mocked(fetchSpendingFeed).mockResolvedValue(spending({
      active: false, accounts: [], counts: { transactions: 0, unplaced: 0, unplaced_months: [] },
    }))
    mount()
    const summary = await screen.findByRole('navigation', { name: 'Connections summary' })
    expect(within(summary).getByRole('link', { name: '1 of 1 account updates on its own' })).toBeTruthy()
    expect(await within(summary).findByText('No transaction accounts linked')).toBeTruthy()
    expect(within(summary).queryByRole('link', { name: /Place/ })).toBeNull()
    expect(within(summary).getAllByText('Off')).toHaveLength(2)
  })

  it('shares the spending card’s placement target and reads the feed only once', async () => {
    mount()
    const summary = await screen.findByRole('navigation', { name: 'Connections summary' })
    const place = await within(summary).findByRole('link', { name: 'Place them →' })
    expect(place.getAttribute('href')).toBe('/spending?section=transactions&month=2026-11-01&state=unplaced')
    expect(screen.getAllByRole('link', { name: 'Place them →' })).toHaveLength(2)
    expect(fetchSpendingFeed).toHaveBeenCalledTimes(1)
    expect(getSnapshot(CONNECTIONS_ATTENTION_SNAPSHOT)).toEqual({ count: 0 })
  })

  it('targets the login that needs sign-in when institutions have the same name', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      connections: [login(), login({ id: 2, status: 'needs_reconnect', accounts: [] })],
      attention: ['Example Bank needs you to sign in again'],
    }))
    mount()
    const link = await screen.findByRole('link', { name: 'Find login' })
    expect(link.getAttribute('href')).toBe('#connection-login-2')
    expect(document.getElementById('connection-login-2')?.closest('tbody')?.dataset.login).toBe('2')
  })

  it('keeps the page’s actions in the title row: read now, add a login, and the check for new logins', async () => {
    mount()
    const read = await screen.findByRole('button', { name: 'Read balances now' })
    const actions = read.closest('.page-frame-actions') as HTMLElement
    expect(actions).not.toBeNull()
    expect(within(actions).getByRole('button', { name: 'Add a login' })).toBeTruthy()
    expect(within(actions).getByRole('button', { name: 'Check for new logins' })).toBeTruthy()
    expect(read.className).toContain('button-primary')
  })

  it('offers no check for new logins when SnapTrade is not set up', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      providers: {
        plaid: { configured: true, environment: 'production', items_used: 3, items_limit: 10, missing: [] },
        snaptrade: { configured: false, missing: ['SNAPTRADE_CLIENT_ID'] },
      },
    }))
    mount()
    await screen.findByRole('button', { name: 'Read balances now' })
    expect(screen.queryByRole('button', { name: 'Check for new logins' })).toBeNull()
  })

  it('stands as four cards: the logins, how each account updates, spending, and recording', async () => {
    mount()
    await screen.findByRole('button', { name: 'Read balances now' })
    const cards = [...page().querySelectorAll('.card-grid > section.card')]
    expect(cards.map((card) => card.id)).toEqual(['logins', 'coverage', 'spending', 'recording'])
    expect(cards.map((card) => card.querySelector('h2')?.textContent)).toEqual([
      'Logins', 'How each account updates', 'Spending', 'Recording',
    ])
    expect(screen.getByRole('link', { name: /Open the Monthly update/ }).getAttribute('href')).toBe('/update')
    expect(screen.getByRole('link', { name: /How connections work/ }).getAttribute('href')).toBe('/guide#page-connections')
  })

  it('names the missing variables and links to the guide when nothing is configured', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      providers: {
        plaid: { configured: false, environment: 'production', items_used: 0, items_limit: 10, missing: ['PLAID_CLIENT_ID', 'PLAID_SECRET'] },
        snaptrade: { configured: false, missing: ['SNAPTRADE_CLIENT_ID', 'SNAPTRADE_CONSUMER_KEY'] },
      },
      connections: [],
    }))
    mount()
    expect(await screen.findByRole('heading', { name: 'Not set up on this server' })).toBeTruthy()
    for (const name of ['PLAID_CLIENT_ID', 'PLAID_SECRET', 'SNAPTRADE_CLIENT_ID', 'SNAPTRADE_CONSUMER_KEY']) {
      expect(within(page()).getByText(name).tagName).toBe('CODE')
    }
    expect(within(page()).getByRole('link', { name: /How connections work/ }).getAttribute('href')).toBe(
      '/guide#page-connections',
    )
    expect(screen.queryByRole('button', { name: /Read balances now/ })).toBeNull()
    // Nothing is set up, so there is no sentence about reads under the title either.
    expect(page().querySelector('.connections-sentence')).toBeNull()
    // Nor a Spending card, and nothing asked of its routes.
    expect(document.getElementById('spending')).toBeNull()
    expect(fetchSpendingFeed).not.toHaveBeenCalled()
  })

  it('still lists the logins that exist when neither provider is set up any more', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      providers: {
        plaid: { configured: false, environment: 'production', items_used: 3, items_limit: 10, missing: ['PLAID_SECRET'] },
        snaptrade: { configured: false, missing: ['SNAPTRADE_CONSUMER_KEY'] },
      },
      connections: [login({ institution_name: 'Example Bank' })],
    }))
    mount()
    expect(await screen.findByRole('heading', { name: 'Not set up on this server' })).toBeTruthy()
    expect(within(page()).getByText('PLAID_SECRET').tagName).toBe('CODE')
    const table = screen.getByRole('table', { name: 'Logins and their accounts' })
    expect(within(table).getByRole('rowheader', { name: /^Example Bank/ })).toBeTruthy()
    // Nothing that would call a provider is offered from the title row.
    expect(screen.queryByRole('button', { name: 'Read balances now' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add a login' })).toBeNull()
    expect(document.getElementById('spending')).toBeNull()
  })

  it('reads every login now and says how many were read', async () => {
    vi.mocked(syncConnections).mockResolvedValue({
      at: at(2027, 1, 1), trigger: 'manual', ok: true, duration_ms: 900, month: null, spending: null, error: null,
      connections: [{ connection_id: 1, provider: 'plaid', institution_name: 'Example Bank', ok: true, accounts: 1, error: null, transactions: null }],
    })
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Read balances now' }))
    expect(await screen.findByText('Read 1 login')).toBeTruthy()
    expect(syncConnections).toHaveBeenCalledTimes(1)
    expect(fetchConnections).toHaveBeenCalledTimes(2)
  })

  it('names a login that now needs the reader after a partial read', async () => {
    vi.mocked(syncConnections).mockResolvedValue({
      at: at(2027, 1, 1), trigger: 'manual', ok: false, duration_ms: 900, month: null, spending: null, error: null,
      connections: [
        { connection_id: 1, provider: 'plaid', institution_name: 'Example Bank', ok: false, accounts: 0, error: 'Sign in again', transactions: null },
        { connection_id: 2, provider: 'snaptrade', institution_name: 'Example Brokerage', ok: true, accounts: 1, error: null, transactions: null },
      ],
    })
    mount()
    await screen.findByRole('button', { name: 'Read balances now' })
    vi.mocked(fetchConnections).mockResolvedValue(overview({ connections: [login({ status: 'needs_reconnect' })] }))
    fireEvent.click(screen.getByRole('button', { name: 'Read balances now' }))
    expect(await screen.findByText('Read 1 of 2 logins: Example Bank needs you to sign in again')).toBeTruthy()
  })

  it('says a busy read in the server’s own words', async () => {
    vi.mocked(syncConnections).mockRejectedValue(new ApiError('A read is already running.', 409, 'sync_busy'))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Read balances now' }))
    expect(await screen.findByText('A read is already running.')).toBeTruthy()
  })

  it('reads the page again after a read that failed or timed out: the server may have finished it', async () => {
    vi.mocked(syncConnections).mockRejectedValue(new ApiError('Request timed out', 0))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Read balances now' }))
    expect(await screen.findByText('the request timed out')).toBeTruthy()
    await waitFor(() => expect(fetchConnections).toHaveBeenCalledTimes(2))
  })

  it('reads the roster and the household afresh on every visit, so an account added in Settings is a target', async () => {
    const first = mount()
    await screen.findByRole('button', { name: 'Read balances now' })
    expect(fetchConnections).toHaveBeenCalledTimes(1)
    first.unmount()
    // Added in Settings meanwhile: the roster names it and the server's coverage lists it.
    vi.mocked(fetchAccounts).mockResolvedValue([...ACCOUNTS, { ...ACCOUNTS[0], id: 99, name: 'New Example Savings', slug: 'new-example-savings' }])
    vi.mocked(fetchConnections).mockResolvedValue(
      overview({ coverage: [...COVERAGE, { account_id: 99, mechanism: 'manual', detail: null, rule: null }] }),
    )
    mount()
    const select = await screen.findByRole('combobox', { name: 'What Everyday Checking ··1234 fills' })
    expect(within(select).getByRole('option', { name: 'New Example Savings' })).toBeTruthy()
    expect(fetchConnections).toHaveBeenCalledTimes(2)
    expect(fetchAccounts).toHaveBeenCalledTimes(2)
    expect(fetchHousehold).toHaveBeenCalledTimes(2)
  })

  it('says a failed first load in the page’s frame and reads again on Retry', async () => {
    vi.mocked(fetchConnections).mockRejectedValue(new ApiError('Not available', 503))
    mount()
    // The frame's own banner (a toast region is an alert too).
    const alert = await waitFor(() => {
      const banner = page().querySelector<HTMLElement>('.error-banner[role="alert"]')
      if (banner === null) throw new Error('no banner yet')
      return banner
    })
    expect(alert.textContent).toMatch(/Couldn't load the account connections/)
    // No actions without an overview to say what is set up.
    expect(screen.queryByRole('button', { name: 'Read balances now' })).toBeNull()
    vi.mocked(fetchConnections).mockResolvedValue(overview())
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('button', { name: 'Read balances now' })).toBeTruthy()
  })

  it('keeps what it had on screen when a later read fails, and says so', async () => {
    mount()
    await screen.findByRole('table', { name: 'Logins and their accounts' })
    vi.mocked(fetchConnections).mockRejectedValue(new ApiError('Not available', 503))
    vi.mocked(syncConnections).mockRejectedValue(new ApiError('A read is already running.', 409, 'sync_busy'))
    fireEvent.click(screen.getByRole('button', { name: 'Read balances now' }))
    expect(await screen.findByText(/Showing earlier data/)).toBeTruthy()
    expect(screen.getByRole('table', { name: 'Logins and their accounts' })).toBeTruthy()
  })
})

// The list Data health and the sidebar's count say, in words, at the top of the page (attention.py).
describe('ConnectionsPage — what needs the reader', () => {
  it('lists each thing that needs the reader as a sentence, first on the page', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      attention: [
        'Example Bank needs you to sign in again',
        'Example Plan no longer lists Old Account, which fills a dashboard account',
      ],
    }))
    mount()
    const notice = await screen.findByRole('region', { name: 'Needs attention' })
    expect(within(notice).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Example Bank needs you to sign in again.',
      'Example Plan no longer lists Old Account, which fills a dashboard account.',
    ])
    expect(page().querySelector('.card-grid')?.firstElementChild).toBe(notice)
  })

  it('draws no notice when nothing needs the reader', async () => {
    mount()
    await screen.findByRole('button', { name: 'Read balances now' })
    expect(screen.queryByRole('region', { name: 'Needs attention' })).toBeNull()
  })

  it('writes the count the sidebar shows from every overview it reads, so the two are one answer', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({ attention: ['Example Bank could not be read'] }))
    mount()
    await screen.findByRole('region', { name: 'Needs attention' })
    expect(getSnapshot(CONNECTIONS_ATTENTION_SNAPSHOT)).toEqual({ count: 1 })
    // The reader mends it; the next overview clears the mark without a read of its own.
    vi.mocked(removeConnection).mockResolvedValue(undefined)
    vi.mocked(fetchConnections).mockResolvedValue(overview({ connections: [], attention: [] }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove Example Bank' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove login' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Needs attention' })).toBeNull())
    expect(getSnapshot(CONNECTIONS_ATTENTION_SNAPSHOT)).toEqual({ count: 0 })
  })

  it('leaves the sidebar’s count alone when the overview could not be read', async () => {
    vi.mocked(fetchConnections).mockRejectedValue(new ApiError('Not available', 503))
    mount()
    await screen.findByRole('alert')
    expect(getSnapshot(CONNECTIONS_ATTENTION_SNAPSHOT)).toBeUndefined()
  })
})

// SnapTrade's portal is a full-page redirect back to this page's own address (returning.ts).
describe('ConnectionsPage — back from SnapTrade (§11.3)', () => {
  it('takes the flag once as it mounts and asks the server what arrived, once', async () => {
    vi.mocked(reconcileSnaptrade).mockResolvedValue({ added: 0, already_linked: null, connections: [] })
    markReturning()
    mount()
    await screen.findByRole('button', { name: 'Read balances now' })
    await waitFor(() => expect(reconcileSnaptrade).toHaveBeenCalledTimes(1))
    expect(sessionStorage.getItem('connections:returning')).toBeNull()
  })

  it('asks nothing of SnapTrade on an ordinary visit', async () => {
    mount()
    await screen.findByRole('button', { name: 'Read balances now' })
    expect(reconcileSnaptrade).not.toHaveBeenCalled()
  })

  // The app lazy-loads its routes under one Suspense (Layout.tsx). When something in that boundary
  // suspends in the same pass, the page's first render is thrown away before it commits, and the
  // render that does commit starts the page from nothing: the return must survive that.
  it('still asks what arrived when its first render is thrown away by a sibling that suspends', async () => {
    vi.mocked(reconcileSnaptrade).mockResolvedValue({ added: 0, already_linked: null, connections: [] })
    let release: () => void = () => {}
    let open = false
    const gate = new Promise<void>((resolve) => { release = resolve }).then(() => { open = true })
    function Later() {
      if (!open) throw gate
      return <p>Later is in</p>
    }
    markReturning()
    render(
      <MemoryRouter>
        <ToastProvider>
          <ConfirmProvider>
            <DetailPanelProvider>
              <Suspense fallback={<p>Loading…</p>}>
                <ConnectionsPage />
                <Later />
              </Suspense>
            </DetailPanelProvider>
          </ConfirmProvider>
        </ToastProvider>
      </MemoryRouter>,
    )
    expect(await screen.findByText('Loading…')).toBeTruthy()
    await act(async () => { release() })
    expect(await screen.findByText('Later is in', undefined, { timeout: 3000 })).toBeTruthy()
    await screen.findByRole('button', { name: 'Read balances now' })
    await waitFor(() => expect(reconcileSnaptrade).toHaveBeenCalledTimes(1))
    expect(sessionStorage.getItem('connections:returning')).toBeNull()
  })

  // Development runs every effect twice on mount: the second run must neither lose the return nor
  // ask again.
  it('asks once under StrictMode, and a reload asks nothing', async () => {
    vi.mocked(reconcileSnaptrade).mockResolvedValue({ added: 0, already_linked: null, connections: [] })
    markReturning()
    const first = render(
      <StrictMode>
        <MemoryRouter>
          <ToastProvider>
            <ConfirmProvider>
              <DetailPanelProvider>
                <ConnectionsPage />
              </DetailPanelProvider>
            </ConfirmProvider>
          </ToastProvider>
        </MemoryRouter>
      </StrictMode>,
    )
    await screen.findByRole('button', { name: 'Read balances now' })
    await waitFor(() => expect(reconcileSnaptrade).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(reconcileSnaptrade).toHaveBeenCalledTimes(1)
    expect(sessionStorage.getItem('connections:returning')).toBeNull()
    first.unmount()
    mount()
    await screen.findByRole('button', { name: 'Read balances now' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(reconcileSnaptrade).toHaveBeenCalledTimes(1)
  })
})

describe('ConnectionsPage — the logins (§11.2)', () => {
  it('says there are no logins yet when the server is set up but nothing is linked', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({ connections: [] }))
    mount()
    expect(await screen.findByText('No logins yet. Add one to start reading balances.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add a login' })).toBeTruthy()
  })

  it('words each status, with the error’s sentence and a consent that ends within 30 days', async () => {
    setServerToday('2027-01-01')
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      connections: [
        login({ id: 1, institution_name: 'Example Bank', consent_expires_at: at(2027, 1, 20, 12) }),
        login({ id: 2, institution_name: 'Example Card', status: 'needs_reconnect', accounts: [] }),
        login({ id: 3, institution_name: 'Example Brokerage', provider: 'snaptrade', status: 'error', status_detail: 'The brokerage did not answer.', accounts: [] }),
      ],
    }))
    mount()
    const table = await screen.findByRole('table', { name: 'Logins and their accounts' })
    const row = (name: string) => within(table).getByRole('rowheader', { name: new RegExp(`^${name}`) }).closest('tr') as HTMLElement
    expect(within(row('Example Bank')).getByText('Reading daily')).toBeTruthy()
    expect(within(row('Example Bank')).getByText('Consent ends Jan 20, 2027')).toBeTruthy()
    expect(within(row('Example Bank')).getByText('Plaid')).toBeTruthy()
    const card2 = within(row('Example Card')).getByText('Needs you to sign in again')
    expect(card2.className).toContain('needs-attention')
    // Reconnect only when it needs it, beside its kebab; always in the kebab.
    expect(within(row('Example Card')).getByRole('button', { name: 'Reconnect Example Card' })).toBeTruthy()
    expect(within(row('Example Bank')).queryByRole('button', { name: 'Reconnect Example Bank' })).toBeNull()
    expect(within(row('Example Bank')).getByRole('button', { name: 'Sign in to Example Bank again' })).toBeTruthy()
    expect(within(row('Example Brokerage')).getByText('Could not be read: The brokerage did not answer.')).toBeTruthy()
    expect(within(row('Example Brokerage')).getByText('SnapTrade')).toBeTruthy()
  })

  it('lists each login’s accounts with mask, type, the value read and when', async () => {
    setServerToday('2027-01-01')
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      connections: [login({
        accounts: [
          external(7, { last_balance_at: at(2027, 1, 1) }),
          external(8, { name: 'Old Card', mask: '9876', kind: 'credit', subtype: 'credit_card', is_gone: true, last_balance: '42.10' }),
        ],
      })],
    }))
    mount()
    const table = await screen.findByRole('table', { name: 'Logins and their accounts' })
    const checking = table.querySelector('[data-external="7"]') as HTMLElement
    // The cell stays a cell; its lines stack in an inner element.
    const cell = checking.querySelector('td.connections-account') as HTMLElement
    expect(cell.children).toHaveLength(1)
    expect(cell.firstElementChild?.className).toBe('connections-account-stack')
    expect(checking.textContent).toContain('Everyday Checking ··1234')
    expect(checking.textContent).toContain('checking')
    expect(checking.textContent).toContain('$1,500.25')
    expect(checking.textContent).toContain('today at 6:00 AM')
    const gone = table.querySelector('[data-external="8"]') as HTMLElement
    expect(screen.getByText('1 linked account')).toBeTruthy()
    expect(within(gone).getByText('No longer listed')).toBeTruthy()
    // It keeps its control.
    expect(within(gone).getByRole('combobox', { name: 'What Old Card ··9876 fills' })).toBeTruthy()
    expect(gone.textContent).toContain('credit card')
  })

  it('asks a newly linked login to choose what each account fills, and preselects nothing', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({ connections: [login({ accounts: [external(7)] })] }))
    mount()
    expect(await screen.findByText('Choose what each account fills.')).toBeTruthy()
    // The dashboard has an "Everyday Checking" too; the select still says Nothing yet.
    const select = screen.getByRole('combobox', { name: 'What Everyday Checking ··1234 fills' }) as HTMLSelectElement
    expect(select.value).toBe('unmapped')
    expect(select.selectedOptions[0].textContent).toBe('Nothing yet')
  })

  it('saves whose login it is on change', async () => {
    vi.mocked(patchConnection).mockResolvedValue(login({ person_id: 2 }))
    mount()
    const select = await screen.findByRole('combobox', { name: 'Whose login is Example Bank' }) as HTMLSelectElement
    expect([...select.options].map((option) => option.textContent)).toEqual(['Joint', 'Alex', 'Sam'])
    expect(select.value).toBe('1')
    fireEvent.change(select, { target: { value: '' } })
    await waitFor(() => expect(patchConnection).toHaveBeenCalledWith(1, { person_id: null }))
  })

  it('saves whose login it is one change at a time, the latest winning, without dropping the caret', async () => {
    let answer: (saved: ReturnType<typeof login>) => void = () => {}
    vi.mocked(patchConnection)
      .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
      .mockResolvedValueOnce(login({ person_id: 2 }))
    mount()
    const select = await screen.findByRole('combobox', { name: 'Whose login is Example Bank' }) as HTMLSelectElement
    select.focus()
    fireEvent.change(select, { target: { value: '' } })
    fireEvent.change(select, { target: { value: '2' } })
    expect(select.disabled).toBe(false)
    expect(document.activeElement).toBe(select)
    expect(select.value).toBe('2')
    expect(patchConnection).toHaveBeenCalledTimes(1)
    vi.mocked(fetchConnections).mockResolvedValue(overview({ connections: [login({ person_id: 2 })] }))
    answer(login({ person_id: null }))
    await waitFor(() => expect(patchConnection).toHaveBeenCalledTimes(2))
    expect(vi.mocked(patchConnection).mock.calls[1]).toEqual([1, { person_id: 2 }])
    await waitFor(() => expect(select.getAttribute('aria-busy')).toBeNull())
    expect(select.value).toBe('2')
  })

  it('removes a Plaid login after a confirmation that says the slot is spent for good', async () => {
    vi.mocked(removeConnection).mockResolvedValue(undefined)
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Example Bank' }))
    expect(await screen.findByText(/Removing does not give the login back: Plaid counts it for good\./)).toBeTruthy()
    vi.mocked(fetchConnections).mockResolvedValue(overview({ connections: [] }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove login' }))
    await waitFor(() => expect(removeConnection).toHaveBeenCalledWith(1))
    expect(await screen.findByText('Removed the Example Bank login')).toBeTruthy()
    expect(await screen.findByText('No logins yet. Add one to start reading balances.')).toBeTruthy()
  })

  it('keeps the login and says why when the provider cannot be reached, then reads the page again', async () => {
    // The server's real answer: a coded 502 (spec §10.2).
    vi.mocked(removeConnection).mockRejectedValue(
      new ApiError('Plaid could not be reached. The login was kept.', 502, 'provider_unavailable'),
    )
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Example Bank' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove login' }))
    expect(await screen.findByText('Plaid could not be reached. The login was kept.')).toBeTruthy()
    expect(screen.getByRole('rowheader', { name: /^Example Bank/ })).toBeTruthy()
    await waitFor(() => expect(fetchConnections).toHaveBeenCalledTimes(2))
  })

  it('reads the page again after a remove that timed out: the server may have removed it', async () => {
    vi.mocked(removeConnection).mockRejectedValue(new ApiError('Request timed out', 0))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Example Bank' }))
    vi.mocked(fetchConnections).mockResolvedValue(overview({ connections: [] }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove login' }))
    expect(await screen.findByText('the request timed out')).toBeTruthy()
    expect(await screen.findByText('No logins yet. Add one to start reading balances.')).toBeTruthy()
  })

  it('asks about Remove beside the row’s kebab, which is on screen, and hands the caret back to it', async () => {
    mount()
    const remove = await screen.findByRole('button', { name: 'Remove Example Bank' })
    const kebab = remove.closest('.row-actions-group')?.querySelector<HTMLElement>('[data-row-more]') as HTMLElement
    expect(kebab).toBeTruthy()
    kebab.focus()
    fireEvent.click(remove)
    expect(await screen.findByText('Remove the Example Bank login?')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByText('Remove the Example Bank login?')).toBeNull())
    expect(document.activeElement).toBe(kebab)
    expect(removeConnection).not.toHaveBeenCalled()
  })
})

describe('ConnectionsPage — how each account updates (§11.4)', () => {
  const table = () => screen.findByRole('table', { name: 'How each account updates' })
  const rowOf = (id: number) => document.querySelector(`[data-coverage="${id}"]`) as HTMLElement

  it('lists every account in the roster’s order and grouping with its mechanism in words', async () => {
    mount()
    const coverage = await table()
    expect(within(coverage).getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual([
      'Cash', 'Pre-tax', 'Taxable', 'Liabilities',
    ])
    expect([...coverage.querySelectorAll('.connections-method')].map((cell) => cell.textContent)).toEqual([
      'Linked', 'Manual', 'Total', 'Estimated', 'Estimated', 'Manual', 'Rule',
    ])
    expect([...page().querySelectorAll('.connections-breakdown li')].map((item) => item.textContent)).toEqual([
      '1 linked', '2 estimated', '1 rule', '2 manual',
    ])
    const cells = (row: Element) => [...row.querySelectorAll('.col-identity, .connections-mechanism')].map((cell) => cell.textContent)
    expect([...coverage.querySelectorAll('[data-coverage]')].map(cells)).toEqual([
      ['Everyday Checking', 'Example Bank'],
      ['Rainy Day Savings', 'Typed each month'],
      ['Example Plan', 'Sum of its components'],
      ['Plan Traditional', 'Estimated from Example Plan Total'],
      ['Plan Match', 'Estimated from Example Plan Total'],
      ['Example Brokerage', 'Typed each month'],
      ['Example Loan', 'Changes by −$50.00 each month'],
    ])
    expect(page().querySelector('.connections-coverage-count')?.textContent).toBe('4 of 6 update on their own')
    const breakdown = page().querySelector('.connections-breakdown') as HTMLElement
    expect(within(breakdown).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      '1 linked', '2 estimated', '1 rule', '2 manual',
    ])
    expect(within(rowOf(30)).getByText('Total')).toBeTruthy()
    // Only manual and rule rows have a kebab.
    expect(within(rowOf(12)).queryByRole('button')).toBeNull()
    expect(within(rowOf(30)).queryByRole('button')).toBeNull()
    expect(within(rowOf(13)).getByRole('button', { name: 'More actions for Rainy Day Savings' })).toBeTruthy()
  })

  it('keeps a typed account the same each month, and both counts follow', async () => {
    vi.mocked(putAccountRule).mockResolvedValue({ account_id: 13, kind: 'carry_forward', amount: null })
    mount()
    await table()
    vi.mocked(fetchConnections).mockResolvedValue(overview({ counts: { accounts: 6, synced: 1, estimated: 2, rule: 2, manual: 1 } }))
    fireEvent.click(within(rowOf(13)).getByRole('button', { name: 'Keep Rainy Day Savings the same each month' }))
    await waitFor(() => expect(putAccountRule).toHaveBeenCalledWith(13, { kind: 'carry_forward' }))
    await waitFor(() => expect(page().querySelector('.connections-coverage-count')?.textContent).toBe('5 of 6 update on their own'))
    expect(screen.getByRole('link', { name: '5 of 6 accounts update on their own' })).toBeTruthy()
    expect(screen.getByText('2 rules')).toBeTruthy()
  })

  it('changes an account by a signed amount each month through a small dialog', async () => {
    vi.mocked(putAccountRule).mockResolvedValue({ account_id: 21, kind: 'monthly_step', amount: '-25.00' })
    mount()
    await table()
    fireEvent.click(within(rowOf(21)).getByRole('button', { name: 'Change Example Brokerage by an amount each month' }))
    const box = await screen.findByLabelText('Change each month')
    fireEvent.change(box, { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }))
    expect(await screen.findByText('Use an amount other than zero.')).toBeTruthy()
    expect(putAccountRule).not.toHaveBeenCalled()
    fireEvent.change(box, { target: { value: '-25.00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }))
    await waitFor(() => expect(putAccountRule).toHaveBeenCalledWith(21, { kind: 'monthly_step', amount: '-25.00' }))
    await waitFor(() => expect(screen.queryByLabelText('Change each month')).toBeNull())
  })

  it('opens the step dialog on the stored amount and keeps a refusal beside it', async () => {
    vi.mocked(putAccountRule).mockRejectedValue(new ApiError('Example Loan is not an account the rules can follow.', 422))
    mount()
    await table()
    fireEvent.click(within(rowOf(40)).getByRole('button', { name: 'Change Example Loan by an amount each month' }))
    const box = await screen.findByLabelText('Change each month') as HTMLInputElement
    expect(box.value).toBe('-50.00')
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }))
    expect(await screen.findByText('Example Loan is not an account the rules can follow.')).toBeTruthy()
    expect(screen.getByLabelText('Change each month')).toBeTruthy()
  })

  it('asks before a typed amount is thrown away, and closes at once when nothing changed', async () => {
    mount()
    await table()
    const open = () => fireEvent.click(within(rowOf(40)).getByRole('button', { name: 'Change Example Loan by an amount each month' }))
    const question = () => screen.queryByRole('alertdialog', { name: 'Discard your changes?' })
    open()
    const box = await screen.findByLabelText('Change each month')
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(question()).toBeNull()
    await waitFor(() => expect(screen.queryByLabelText('Change each month')).toBeNull())
    open()
    const again = await screen.findByLabelText('Change each month')
    fireEvent.change(again, { target: { value: '-60.00' } })
    fireEvent.keyDown(again, { key: 'Escape' })
    expect(question()).toBeTruthy()
  })

  it('keeps the rule dialog’s Cancel in the tab order, quiet, while its save runs', async () => {
    vi.mocked(putAccountRule).mockReturnValue(new Promise(() => {}))
    mount()
    await table()
    fireEvent.click(within(rowOf(21)).getByRole('button', { name: 'Change Example Brokerage by an amount each month' }))
    fireEvent.change(await screen.findByLabelText('Change each month'), { target: { value: '25' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }))
    const cancel = await screen.findByRole('button', { name: 'Cancel' }) as HTMLButtonElement
    await waitFor(() => expect(cancel.getAttribute('aria-disabled')).toBe('true'))
    expect(cancel.disabled).toBe(false)
  })

  it('types a rule account by hand again by deleting its rule', async () => {
    vi.mocked(deleteAccountRule).mockResolvedValue(undefined)
    mount()
    await table()
    expect(within(rowOf(13)).queryByRole('button', { name: 'Type Rainy Day Savings each month' })).toBeNull()
    fireEvent.click(within(rowOf(40)).getByRole('button', { name: 'Type Example Loan each month' }))
    await waitFor(() => expect(deleteAccountRule).toHaveBeenCalledWith(40))
    expect(fetchConnections).toHaveBeenCalledTimes(2)
  })
})

describe('ConnectionsPage — recording and recent reads (§11.5, §11.6)', () => {
  it('saves the recording switch and says what it does', async () => {
    vi.mocked(putConnectionSettings).mockResolvedValue({ auto_record: false, auto_record_spending: true })
    mount()
    const toggle = await screen.findByRole('switch', { name: 'Record each month’s balances on the 1st' }) as HTMLInputElement
    expect(toggle.checked).toBe(true)
    expect(screen.getByText(/^The dashboard fills in what it read.*It never changes a month you have typed in or closed\.$/)).toBeTruthy()
    fireEvent.click(toggle)
    await waitFor(() => expect(putConnectionSettings).toHaveBeenCalledWith({ auto_record: false }))
    await waitFor(() => expect(toggle.checked).toBe(false))
  })

  it('keeps its own saved answer over an overview read that started before the save', async () => {
    vi.mocked(syncConnections).mockResolvedValue({
      at: '2027-01-01T14:00:00+00:00', trigger: 'manual', ok: true, duration_ms: 900, month: null, spending: null, error: null, connections: [],
    })
    vi.mocked(putConnectionSettings).mockResolvedValue({ auto_record: false, auto_record_spending: true })
    mount()
    const toggle = await screen.findByRole('switch', { name: 'Record each month’s balances on the 1st' }) as HTMLInputElement
    // A read starts, and its answer (from before the switch moved) is slow to come.
    let late: (value: ReturnType<typeof overview>) => void = () => {}
    vi.mocked(fetchConnections).mockImplementationOnce(() => new Promise((resolve) => { late = resolve }))
    fireEvent.click(screen.getByRole('button', { name: 'Read balances now' }))
    await waitFor(() => expect(fetchConnections).toHaveBeenCalledTimes(2))
    fireEvent.click(toggle)
    await waitFor(() => expect(putConnectionSettings).toHaveBeenCalledWith({ auto_record: false }))
    await waitFor(() => expect(toggle.checked).toBe(false))
    late(overview({ auto_record: true }))
    expect(await screen.findByText('No logins to read yet')).toBeTruthy()
    expect(toggle.checked).toBe(false)
  })

  it('puts the switch back when the save is refused', async () => {
    vi.mocked(putConnectionSettings).mockRejectedValue(new ApiError('Could not save the setting.', 422))
    mount()
    const toggle = await screen.findByRole('switch', { name: 'Record each month’s balances on the 1st' }) as HTMLInputElement
    fireEvent.click(toggle)
    expect(await screen.findByText('Could not save the setting.')).toBeTruthy()
    expect(toggle.checked).toBe(true)
  })

  // The second switch (spending-from-transactions spec §10.6): the same control, its own setting.
  const spendingSwitch = () =>
    screen.findByRole('switch', { name: 'Record each month’s spending on the 5th' }) as Promise<HTMLInputElement>

  it('puts the spending switch under the first, with its own sentence', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({ auto_record_spending: false }))
    mount()
    const toggle = await spendingSwitch()
    expect(toggle.checked).toBe(false)
    const balances = screen.getByRole('switch', { name: 'Record each month’s balances on the 1st' }) as HTMLInputElement
    expect(balances.checked).toBe(true)
    const card = document.getElementById('recording') as HTMLElement
    const switches = within(card).getAllByRole('switch')
    expect(switches).toEqual([balances, toggle])
    // Each switch is described by its own sentence, never the other's.
    const note = document.getElementById(toggle.getAttribute('aria-describedby') as string) as HTMLElement
    expect(note.textContent).toBe(
      'On the 5th the dashboard fills in last month’s spending and take-home from your transactions. You still confirm the month. It never changes a month you have typed in or closed.',
    )
    expect(balances.getAttribute('aria-describedby')).not.toBe(toggle.getAttribute('aria-describedby'))
    expect(document.getElementById(balances.getAttribute('aria-describedby') as string)?.textContent).toMatch(
      /^The dashboard fills in what it read/,
    )
  })

  it('saves the spending switch alone, leaving the balances switch as it is', async () => {
    vi.mocked(putConnectionSettings).mockResolvedValue({ auto_record: true, auto_record_spending: false })
    mount()
    const toggle = await spendingSwitch()
    expect(toggle.checked).toBe(true)
    fireEvent.click(toggle)
    await waitFor(() => expect(putConnectionSettings).toHaveBeenCalledWith({ auto_record_spending: false }))
    await waitFor(() => expect(toggle.checked).toBe(false))
    const summary = screen.getByRole('navigation', { name: 'Connections summary' })
    expect(within(summary).getByRole('link', { name: 'Monthly recording 1st Balances On 5th Spending Off' })).toBeTruthy()
    expect((screen.getByRole('switch', { name: 'Record each month’s balances on the 1st' }) as HTMLInputElement).checked).toBe(true)
  })

  it('keeps the spending switch’s saved answer over an overview read that started before the save', async () => {
    vi.mocked(syncConnections).mockResolvedValue({
      at: '2027-01-01T14:00:00+00:00', trigger: 'manual', ok: true, duration_ms: 900, month: null, spending: null, error: null, connections: [],
    })
    vi.mocked(putConnectionSettings).mockResolvedValue({ auto_record: true, auto_record_spending: false })
    mount()
    const toggle = await spendingSwitch()
    let late: (value: ReturnType<typeof overview>) => void = () => {}
    vi.mocked(fetchConnections).mockImplementationOnce(() => new Promise((resolve) => { late = resolve }))
    fireEvent.click(screen.getByRole('button', { name: 'Read balances now' }))
    await waitFor(() => expect(fetchConnections).toHaveBeenCalledTimes(2))
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.checked).toBe(false))
    late(overview({ auto_record: true, auto_record_spending: true }))
    expect(await screen.findByText('No logins to read yet')).toBeTruthy()
    expect(toggle.checked).toBe(false)
    // A read that starts after the save carries the server's own answer again.
    vi.mocked(fetchConnections).mockResolvedValue(overview({ auto_record_spending: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Read balances now' }))
    await waitFor(() => expect(toggle.checked).toBe(true))
  })

  it('keeps one switch’s saved answer without pinning the other', async () => {
    vi.mocked(syncConnections).mockResolvedValue({
      at: '2027-01-01T14:00:00+00:00', trigger: 'manual', ok: true, duration_ms: 900, month: null, spending: null, error: null, connections: [],
    })
    vi.mocked(putConnectionSettings).mockResolvedValue({ auto_record: true, auto_record_spending: false })
    mount()
    const toggle = await spendingSwitch()
    const balances = screen.getByRole('switch', { name: 'Record each month’s balances on the 1st' }) as HTMLInputElement
    let late: (value: ReturnType<typeof overview>) => void = () => {}
    vi.mocked(fetchConnections).mockImplementationOnce(() => new Promise((resolve) => { late = resolve }))
    fireEvent.click(screen.getByRole('button', { name: 'Read balances now' }))
    await waitFor(() => expect(fetchConnections).toHaveBeenCalledTimes(2))
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.checked).toBe(false))
    // The late read says the balances switch went off elsewhere: that part of it stands.
    late(overview({ auto_record: false, auto_record_spending: true }))
    expect(await screen.findByText('No logins to read yet')).toBeTruthy()
    expect(toggle.checked).toBe(false)
    expect(balances.checked).toBe(false)
  })

  it('puts the spending switch back when its save is refused', async () => {
    vi.mocked(putConnectionSettings).mockRejectedValue(new ApiError('Could not save the setting.', 422))
    mount()
    const toggle = await spendingSwitch()
    fireEvent.click(toggle)
    expect(await screen.findByText('Could not save the setting.')).toBeTruthy()
    expect(toggle.checked).toBe(true)
    expect(within(screen.getByRole('navigation', { name: 'Connections summary' })).getAllByText('On')).toHaveLength(2)
  })

  it('lists recent reads: when, what started it, logins read, what failed and why, and the month', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      runs: [{
        at: '2027-01-01T14:00:00+00:00', trigger: 'scheduled', ok: false, duration_ms: 1200, error: null,
        connections: [
          { connection_id: 1, provider: 'plaid', institution_name: 'Example Bank', ok: true, accounts: 1, error: null, transactions: null },
          { connection_id: 2, provider: 'plaid', institution_name: 'Example Card', ok: false, accounts: 0, error: 'The bank asked for a new sign-in.', transactions: null },
        ],
        month: { month: '2027-01-01', action: 'recorded', detail: 'Recorded Jan 2027 from linked accounts', batch_id: null },
        spending: null,
      }],
    }))
    mount()
    const reads = await screen.findByText('Recent reads')
    const list = reads.closest('details') as HTMLElement
    expect(within(list).getByText('Daily read')).toBeTruthy()
    expect(within(list).getByText('1 of 2 logins read')).toBeTruthy()
    expect(within(list).getByText('Example Card: The bank asked for a new sign-in.')).toBeTruthy()
    expect(within(list).getByText('Recorded Jan 2027 from linked accounts')).toBeTruthy()
  })
})

// The Spending card (spending-from-transactions spec §10), as a card of this page.
describe('ConnectionsPage — the Spending card', () => {
  it('draws the card when only one provider is set up', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      providers: {
        plaid: { configured: true, environment: 'production', items_used: 3, items_limit: 10, missing: [] },
        snaptrade: { configured: false, missing: ['SNAPTRADE_CLIENT_ID'] },
      },
    }))
    mount()
    expect(await screen.findByRole('table', { name: 'Which accounts count as spending' })).toBeTruthy()
  })

  it('reads the card again each time the page reads its overview again', async () => {
    vi.mocked(syncConnections).mockResolvedValue({
      at: '2027-01-01T14:00:00+00:00', trigger: 'manual', ok: true, duration_ms: 900, month: null, spending: null, error: null, connections: [],
    })
    mount()
    await screen.findByRole('table', { name: 'Which accounts count as spending' })
    expect(fetchSpendingFeed).toHaveBeenCalledTimes(1)
    const summary = screen.getByRole('navigation', { name: 'Connections summary' })
    expect(within(summary).getByText('12 transactions need a category.')).toBeTruthy()
    vi.mocked(fetchSpendingFeed).mockResolvedValue(spending({
      counts: { transactions: 654, unplaced: 0, unplaced_months: [] },
    }))
    fireEvent.click(screen.getByRole('button', { name: 'Read balances now' }))
    await waitFor(() => expect(fetchConnections).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(fetchSpendingFeed).toHaveBeenCalledTimes(2))
    expect(await within(summary).findByText('No transactions need a category')).toBeTruthy()
    expect(screen.queryByRole('link', { name: /Place them/ })).toBeNull()
  })

  it('leaves the logins, coverage and recording cards working when the card cannot be read', async () => {
    vi.mocked(fetchSpendingFeed).mockRejectedValue(new ApiError('Not available', 503))
    vi.mocked(putConnectionSettings).mockResolvedValue({ auto_record: false, auto_record_spending: true })
    mount()
    const card = await waitFor(() => {
      const element = document.getElementById('spending')
      if (element === null) throw new Error('no card yet')
      return element
    })
    const banner = await within(card).findByRole('alert')
    expect(banner.textContent).toMatch(/^Couldn't load the spending settings/)
    // The page's own frame says nothing failed: its overview is in.
    expect(screen.getByText('Could not refresh spending')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Place them →' })).toBeNull()
    expect(page().querySelector('.page-frame > .error-banner, .page-frame-body > .error-banner')).toBeNull()
    expect(screen.getByRole('table', { name: 'Logins and their accounts' })).toBeTruthy()
    expect(screen.getByRole('table', { name: 'How each account updates' })).toBeTruthy()
    const toggle = screen.getByRole('switch', { name: 'Record each month’s balances on the 1st' }) as HTMLInputElement
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.checked).toBe(false))
    expect(screen.getByRole('combobox', { name: 'What Everyday Checking ··1234 fills' })).toBeTruthy()
  })

  // Review finding 6: a write on the card can move what needs the reader (an account that counts
  // whose feed has stalled is on the list; switched off, it is not). The page reads its overview
  // again, without remounting the card: an open disclosure stays open.
  it('reads the page’s overview again after a card write, so the attention list follows, keeping the card as it is', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      attention: ['Example Bank’s transactions were last read 4 days ago'],
    }))
    mount()
    const notice = await screen.findByRole('region', { name: 'Needs attention' })
    expect(within(notice).getByText('Example Bank’s transactions were last read 4 days ago.')).toBeTruthy()
    await screen.findByRole('table', { name: 'Which accounts count as spending' })
    const rules = document.querySelector('#spending details:not(.connections-compare)') as HTMLDetailsElement
    rules.open = true
    fireEvent(rules, new Event('toggle'))
    const card = document.getElementById('spending')
    vi.mocked(fetchConnections).mockResolvedValue(overview({ attention: [] }))
    vi.mocked(putSpendingAccount).mockResolvedValue(feedAccount(7, { counts: false, by_default: false }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Example Bank · Everyday Checking ··1234 counts as spending' }))
    await waitFor(() => expect(fetchConnections).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Needs attention' })).toBeNull())
    expect(getSnapshot(CONNECTIONS_ATTENTION_SNAPSHOT)).toEqual({ count: 0 })
    // The same card, its disclosure still open; and the card read itself once for its write, not
    // again for the page's re-read.
    expect(document.getElementById('spending')).toBe(card)
    expect(rules.open).toBe(true)
    await waitFor(() => expect(fetchSpendingFeed).toHaveBeenCalledTimes(2))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fetchSpendingFeed).toHaveBeenCalledTimes(2)
  })

  it('names a rule’s person from the household the page already read', async () => {
    vi.mocked(fetchSpendingFeed).mockResolvedValue(spending({
      rules: [{
        id: 5, match: 'merchant', pattern: 'example corp payroll', label: 'Example Corp Payroll',
        target: 'take_home', category_id: null, person_id: 2, transactions: 4,
      }],
    }))
    mount()
    expect(await screen.findByText('Example Corp Payroll → Take-home pay, Sam')).toBeTruthy()
    // The page's one household read serves the card too.
    expect(fetchHousehold).toHaveBeenCalledTimes(1)
  })
})

describe('ConnectionsPage — nothing computed, nothing secret', () => {
  it('shows only figures the server sent and keeps nothing in storage', async () => {
    mount()
    await screen.findByRole('table', { name: 'Logins and their accounts' })
    // The one figure in this overview, as sent.
    expect(page().textContent).toContain('$1,500.25')
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })
})
