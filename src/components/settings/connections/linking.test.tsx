import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../api/client'

vi.mock('../../../api/connections', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/connections')>()),
  fetchConnections: vi.fn(),
  createPlaidLinkToken: vi.fn(),
  exchangePlaidToken: vi.fn(),
  snaptradePortal: vi.fn(),
  reconcileSnaptrade: vi.fn(),
  refreshConnection: vi.fn(),
}))
vi.mock('../../../api/netWorth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/netWorth')>()),
  fetchAccounts: vi.fn(),
}))
vi.mock('../../../api/household', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/household')>()),
  fetchHousehold: vi.fn(),
}))
import {
  createPlaidLinkToken,
  exchangePlaidToken,
  fetchConnections,
  reconcileSnaptrade,
  refreshConnection,
  snaptradePortal,
} from '../../../api/connections'
import { fetchHousehold } from '../../../api/household'
import { fetchAccounts } from '../../../api/netWorth'
import { ConfirmProvider } from '../../feedback/confirm'
import ToastProvider from '../../ToastProvider'
import ConnectionsCard from '../ConnectionsCard'
import { resetWarmForTests } from '../settingsPrefetch'
import { ACCOUNTS, PEOPLE, login, overview } from './fixtures.testing'
import { PLAID_SCRIPT_URL, resetPlaidLinkForTests } from './plaidLink'
import { RETURNING_KEY } from './returning'

// Linking (2026-12-17 account connections spec §11.3) with `window.Plaid` stubbed and SnapTrade's
// redirect caught at `location.assign`: nothing here reaches a network.

interface PlaidConfig {
  token: string
  onSuccess: (publicToken: string, metadata: { institution: { institution_id: string; name: string } | null }) => void
  onExit: (error: unknown, metadata: unknown) => void
}

let opened: PlaidConfig[] = []
const destroy = vi.fn()

function stubPlaid() {
  ;(window as { Plaid?: unknown }).Plaid = {
    create: (config: PlaidConfig) => ({ open: () => opened.push(config), exit: vi.fn(), destroy }),
  }
}

function mount(returning = false) {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <ConfirmProvider>
          <ConnectionsCard returning={returning} />
        </ConfirmProvider>
      </ToastProvider>
    </MemoryRouter>,
  )
}

const scripts = () => document.querySelectorAll(`script[src="${PLAID_SCRIPT_URL}"]`)

async function startAdd(choice: RegExp, person?: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'Add a login' }))
  fireEvent.click(screen.getByRole('radio', { name: choice }))
  if (person !== undefined) fireEvent.change(screen.getByLabelText('Whose login'), { target: { value: person } })
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
}

beforeEach(() => {
  resetWarmForTests()
  opened = []
  // A queue of one-time answers a failed test left behind must not answer the next test.
  vi.mocked(exchangePlaidToken).mockReset()
  vi.mocked(fetchConnections).mockResolvedValue(overview())
  vi.mocked(fetchAccounts).mockResolvedValue(ACCOUNTS)
  vi.mocked(fetchHousehold).mockResolvedValue({ people: PEOPLE, marriage_date: null })
  vi.mocked(createPlaidLinkToken).mockResolvedValue({ link_token: 'link-test-token', expiration: '2027-01-01T04:00:00+00:00' })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  resetPlaidLinkForTests()
  delete (window as { Plaid?: unknown }).Plaid
  document.head.querySelectorAll('script').forEach((script) => script.remove())
  sessionStorage.clear()
})

describe('Add a login — the choices (§11.3)', () => {
  it('says what a Plaid login costs before the reader commits, and chooses nothing for them', async () => {
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Add a login' }))
    const radios = screen.getAllByRole('radio') as HTMLInputElement[]
    expect(radios.map((radio) => radio.checked)).toEqual([false, false, false])
    expect(screen.getAllByText('Uses 1 of your 10 lifetime Plaid logins. 7 left.')).toHaveLength(2)
    expect(screen.getByText('Does not use a Plaid login. Reconnects every few weeks.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Continue' }).getAttribute('aria-disabled')).toBe('true')
    // Opening the dialog asks nothing of the server.
    expect(createPlaidLinkToken).not.toHaveBeenCalled()
  })

  it('shuts both Plaid choices at the limit, and an unconfigured provider says why', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      providers: {
        plaid: { configured: true, environment: 'production', items_used: 10, items_limit: 10, missing: [] },
        snaptrade: { configured: false, missing: ['SNAPTRADE_CLIENT_ID'] },
      },
    }))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Add a login' }))
    expect((screen.getByRole('radio', { name: /A bank or credit card/ }) as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByRole('radio', { name: /An investment account/ }) as HTMLInputElement).disabled).toBe(true)
    expect(screen.getAllByText('All 10 lifetime Plaid logins are used.')).toHaveLength(2)
    expect((screen.getByRole('radio', { name: /A brokerage or retirement plan/ }) as HTMLInputElement).disabled).toBe(true)
    expect(screen.getByText('SnapTrade is not set up on this server.')).toBeTruthy()
  })
})

describe('Add a login — Plaid (§11.3)', () => {
  it('posts the public token with the institution and whose login it is, then reads the card again', async () => {
    stubPlaid()
    vi.mocked(exchangePlaidToken).mockResolvedValue(login({ id: 5, institution_name: 'Example Bank' }))
    mount()
    await startAdd(/A bank or credit card/, '2')
    await waitFor(() => expect(opened).toHaveLength(1))
    expect(createPlaidLinkToken).toHaveBeenCalledWith({ mode: 'bank' })
    expect(opened[0].token).toBe('link-test-token')
    opened[0].onSuccess('public-test', { institution: { institution_id: 'ins_1', name: 'Example Bank' } })
    await waitFor(() => expect(exchangePlaidToken).toHaveBeenCalledTimes(1))
    expect(exchangePlaidToken).toHaveBeenCalledWith({
      public_token: 'public-test',
      institution_id: 'ins_1',
      institution_name: 'Example Bank',
      person_id: 2,
      confirm_duplicate: false,
    })
    expect(await screen.findByText('Linked Example Bank. Choose what each account fills.')).toBeTruthy()
    await waitFor(() => expect(fetchConnections).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(destroy).toHaveBeenCalled())
    // The link token is never kept.
    expect(JSON.stringify({ ...localStorage })).not.toContain('link-test-token')
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('link-test-token')
  })

  it('asks for an investment account in investment mode', async () => {
    stubPlaid()
    mount()
    await startAdd(/An investment account/)
    await waitFor(() => expect(createPlaidLinkToken).toHaveBeenCalledWith({ mode: 'investment' }))
  })

  it('asks before a second login at one institution, and posts again with confirm_duplicate', async () => {
    stubPlaid()
    vi.mocked(exchangePlaidToken)
      .mockRejectedValueOnce(new ApiError('Already linked', 409, 'duplicate_institution', { connection_id: 1 }))
      .mockResolvedValueOnce(login({ id: 6 }))
    mount()
    await startAdd(/A bank or credit card/)
    await waitFor(() => expect(opened).toHaveLength(1))
    opened[0].onSuccess('public-test', { institution: { institution_id: 'ins_1', name: 'Example Bank' } })
    expect(await screen.findByText('You already have a login at Example Bank. Link another one?')).toBeTruthy()
    expect(screen.getByText('It uses another Plaid login.')).toBeTruthy()
    expect(exchangePlaidToken).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Link another login' }))
    await waitFor(() => expect(exchangePlaidToken).toHaveBeenCalledTimes(2))
    expect(vi.mocked(exchangePlaidToken).mock.calls[1][0]).toEqual({
      public_token: 'public-test',
      institution_id: 'ins_1',
      institution_name: 'Example Bank',
      person_id: null,
      confirm_duplicate: true,
    })
  })

  it('posts nothing more when the reader declines the second login', async () => {
    stubPlaid()
    vi.mocked(exchangePlaidToken).mockRejectedValue(
      new ApiError('Already linked', 409, 'duplicate_institution', { connection_id: 1 }),
    )
    mount()
    await startAdd(/A bank or credit card/)
    await waitFor(() => expect(opened).toHaveLength(1))
    opened[0].onSuccess('public-test', { institution: { institution_id: 'ins_1', name: 'Example Bank' } })
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add a login' }).getAttribute('aria-busy')).not.toBe('true'))
    expect(exchangePlaidToken).toHaveBeenCalledTimes(1)
  })

  it('offers to save again when the sign-in worked but the save failed, without a second sign-in', async () => {
    stubPlaid()
    vi.mocked(exchangePlaidToken)
      .mockRejectedValueOnce(new ApiError('Bad gateway', 502))
      .mockRejectedValueOnce(new ApiError('Request failed', 0))
      .mockResolvedValueOnce(login({ id: 7, institution_name: 'Example Bank' }))
    mount()
    await startAdd(/A bank or credit card/, '2')
    await waitFor(() => expect(opened).toHaveLength(1))
    opened[0].onSuccess('public-test', { institution: { institution_id: 'ins_1', name: 'Example Bank' } })
    expect(await screen.findByText('You signed in, but the login was not saved')).toBeTruthy()
    expect(screen.getByText(/Starting over may use another Plaid login/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Try saving again' }))
    await waitFor(() => expect(exchangePlaidToken).toHaveBeenCalledTimes(2))
    // A second failure asks again: the reader decides when to stop, never the card.
    fireEvent.click(await screen.findByRole('button', { name: 'Try saving again' }))
    await waitFor(() => expect(exchangePlaidToken).toHaveBeenCalledTimes(3))
    const calls = vi.mocked(exchangePlaidToken).mock.calls
    expect(calls[1][0]).toEqual(calls[0][0])
    expect(calls[2][0]).toEqual(calls[0][0])
    expect(await screen.findByText('Linked Example Bank. Choose what each account fills.')).toBeTruthy()
    // One sign-in, one link token: only the save was repeated.
    expect(opened).toHaveLength(1)
    expect(createPlaidLinkToken).toHaveBeenCalledTimes(1)
  })

  it('reads the card again when the reader gives up on saving, in case the server did save it', async () => {
    stubPlaid()
    vi.mocked(exchangePlaidToken).mockRejectedValue(new ApiError('Bad gateway', 502))
    mount()
    await startAdd(/A bank or credit card/)
    await waitFor(() => expect(opened).toHaveLength(1))
    opened[0].onSuccess('public-test', { institution: { institution_id: 'ins_1', name: 'Example Bank' } })
    await screen.findByText('You signed in, but the login was not saved')
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    await waitFor(() => expect(fetchConnections).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('the server had a problem (HTTP 502)')).toBeTruthy()
    expect(exchangePlaidToken).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['the limit', new ApiError('All 10 lifetime Plaid logins are used.', 409, 'plaid_limit_reached')],
    // Plaid itself said no (a public token it does not accept): it would say no again.
    ['a refusal by Plaid', new ApiError('Plaid did not accept this sign-in. Start again.', 502, 'provider_error')],
  ])('does not offer to save again after %s, which trying again cannot change', async (_what, refusal) => {
    stubPlaid()
    vi.mocked(exchangePlaidToken).mockRejectedValue(refusal)
    mount()
    await startAdd(/A bank or credit card/)
    await waitFor(() => expect(opened).toHaveLength(1))
    opened[0].onSuccess('public-test', { institution: { institution_id: 'ins_1', name: 'Example Bank' } })
    expect(await screen.findByText(refusal.message)).toBeTruthy()
    expect(screen.queryByText('You signed in, but the login was not saved')).toBeNull()
    expect(exchangePlaidToken).toHaveBeenCalledTimes(1)
  })

  it('offers to save again when Plaid could not be reached, in the server’s own words', async () => {
    stubPlaid()
    vi.mocked(exchangePlaidToken)
      .mockRejectedValueOnce(new ApiError('Plaid could not be reached; try again in a minute.', 502, 'provider_unavailable'))
      .mockResolvedValueOnce(login({ id: 8, institution_name: 'Example Bank' }))
    mount()
    await startAdd(/A bank or credit card/)
    await waitFor(() => expect(opened).toHaveLength(1))
    opened[0].onSuccess('public-test', { institution: { institution_id: 'ins_1', name: 'Example Bank' } })
    expect(await screen.findByText(/Plaid could not be reached; try again in a minute\./)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Try saving again' }))
    expect(await screen.findByText('Linked Example Bank. Choose what each account fills.')).toBeTruthy()
  })

  it('posts nothing when the reader leaves Link', async () => {
    stubPlaid()
    mount()
    await startAdd(/A bank or credit card/)
    await waitFor(() => expect(opened).toHaveLength(1))
    opened[0].onExit(null, {})
    await waitFor(() => expect(destroy).toHaveBeenCalled())
    expect(exchangePlaidToken).not.toHaveBeenCalled()
    expect(fetchConnections).toHaveBeenCalledTimes(1)
  })

  it('adds the script tag once across two opens', async () => {
    mount()
    await startAdd(/A bank or credit card/)
    await waitFor(() => expect(scripts()).toHaveLength(1))
    stubPlaid()
    scripts()[0].dispatchEvent(new Event('load'))
    await waitFor(() => expect(opened).toHaveLength(1))
    opened[0].onExit(null, {})
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add a login' }).getAttribute('aria-busy')).not.toBe('true'))

    await startAdd(/A bank or credit card/)
    await waitFor(() => expect(opened).toHaveLength(2))
    expect(scripts()).toHaveLength(1)
  })

  it('says when the script cannot be loaded and offers Retry', async () => {
    mount()
    await startAdd(/A bank or credit card/)
    await waitFor(() => expect(scripts()).toHaveLength(1))
    scripts()[0].dispatchEvent(new Event('error'))
    expect(await screen.findByText("Plaid's sign-in window could not be loaded. Check the connection and try again.")).toBeTruthy()
    expect(exchangePlaidToken).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Retry opening Plaid' }))
    await waitFor(() => expect(createPlaidLinkToken).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(scripts()).toHaveLength(1))
    stubPlaid()
    scripts()[0].dispatchEvent(new Event('load'))
    await waitFor(() => expect(opened).toHaveLength(1))
    expect(screen.queryByText(/could not be loaded/)).toBeNull()
  })

  it('says a refused link token in the server’s words', async () => {
    vi.mocked(createPlaidLinkToken).mockRejectedValue(
      new ApiError('All 10 lifetime Plaid logins are used.', 409, 'plaid_limit_reached'),
    )
    mount()
    await startAdd(/A bank or credit card/)
    expect(await screen.findByText('All 10 lifetime Plaid logins are used.')).toBeTruthy()
    expect(scripts()).toHaveLength(0)
  })
})

describe('Add a login — SnapTrade (§11.3)', () => {
  it('asks for the portal with this server’s Settings page, sets the flag and leaves', async () => {
    const assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, origin: 'http://localhost:3000', assign })
    vi.mocked(snaptradePortal).mockResolvedValue({ redirect_uri: 'https://portal.example.test/connect' })
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Add a login' }))
    fireEvent.click(screen.getByRole('radio', { name: /A brokerage or retirement plan/ }))
    // Whose login is chosen once it arrives: the portal cannot carry it.
    expect(screen.queryByLabelText('Whose login')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://portal.example.test/connect'))
    expect(snaptradePortal).toHaveBeenCalledWith({ return_url: 'http://localhost:3000/settings' })
    expect(sessionStorage.getItem(RETURNING_KEY)).toBe('snaptrade')
  })

  it('reconciles once on the way back and says what arrived', async () => {
    vi.mocked(reconcileSnaptrade).mockResolvedValue({ added: 1, connections: [] })
    mount(true)
    expect(await screen.findByText('1 new login arrived from SnapTrade. Choose what each account fills.')).toBeTruthy()
    expect(reconcileSnaptrade).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(fetchConnections).toHaveBeenCalledTimes(2))
  })

  it('checks for new logins by hand from the card’s kebab', async () => {
    vi.mocked(reconcileSnaptrade).mockResolvedValue({ added: 0, connections: [] })
    mount()
    const menu = await screen.findByRole('group', { name: 'More actions for Account connections' })
    fireEvent.click(within(menu).getByRole('button', { name: 'Check for new logins' }))
    expect(await screen.findByText('No new logins arrived from SnapTrade')).toBeTruthy()
    expect(reconcileSnaptrade).toHaveBeenCalledTimes(1)
  })
})

describe('Reconnect (§11.3)', () => {
  it('opens Link in update mode for a Plaid login, then reads it again', async () => {
    stubPlaid()
    vi.mocked(fetchConnections).mockResolvedValue(overview({ connections: [login({ status: 'needs_reconnect' })] }))
    vi.mocked(refreshConnection).mockResolvedValue(login())
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect Example Bank' }))
    await waitFor(() => expect(opened).toHaveLength(1))
    expect(createPlaidLinkToken).toHaveBeenCalledWith({ mode: 'update', connection_id: 1 })
    opened[0].onSuccess('public-update', { institution: null })
    await waitFor(() => expect(refreshConnection).toHaveBeenCalledWith(1))
    expect(exchangePlaidToken).not.toHaveBeenCalled()
    expect(await screen.findByText('Example Bank is reading again')).toBeTruthy()
  })

  it('sends a SnapTrade login back through the portal with its id', async () => {
    const assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, origin: 'http://localhost:3000', assign })
    vi.mocked(snaptradePortal).mockResolvedValue({ redirect_uri: 'https://portal.example.test/reconnect' })
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      connections: [login({ id: 4, provider: 'snaptrade', institution_name: 'Example Brokerage', status: 'needs_reconnect' })],
    }))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect Example Brokerage' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://portal.example.test/reconnect'))
    expect(snaptradePortal).toHaveBeenCalledWith({ return_url: 'http://localhost:3000/settings', connection_id: 4 })
    expect(sessionStorage.getItem(RETURNING_KEY)).toBe('snaptrade')
  })
})
