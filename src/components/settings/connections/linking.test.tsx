import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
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
  createPlaidLinkToken,
  exchangePlaidToken,
  fetchConnections,
  reconcileSnaptrade,
  refreshConnection,
  snaptradePortal,
} from '../../../api/connections'
import { fetchHousehold } from '../../../api/household'
import { fetchAccounts } from '../../../api/netWorth'
import { clearSnapshots } from '../../../api/snapshotCache'
import ConnectionsPage from '../../../pages/ConnectionsPage'
import { ConfirmProvider } from '../../feedback/confirm'
import ToastProvider from '../../ToastProvider'
import { ACCOUNTS, PEOPLE, login, overview } from './fixtures.testing'
import { getPendingSignIn, resetPendingSignInForTests } from './pendingSignIn'
import { PLAID_SCRIPT_URL, resetPlaidLinkForTests } from './plaidLink'
import { RETURNING_KEY, markReturning, type Returning } from './returning'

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

/** The Connections page. `returning` is the trip to SnapTrade it comes back from: the flag the page
 *  takes as it mounts, set the way the leaving page set it. `address` is where the portal sent it. */
function Address() {
  const { pathname, search } = useLocation()
  return <output data-testid="address">{pathname + search}</output>
}

function mount(returning: Returning | null = null, address = '/') {
  if (returning !== null) markReturning(returning.kind === 'reconnect' ? returning.connectionId : undefined)
  return render(
    <MemoryRouter initialEntries={[address]}>
      <ToastProvider>
        <ConfirmProvider>
          <ConnectionsPage />
          <Address />
        </ConfirmProvider>
      </ToastProvider>
    </MemoryRouter>,
  )
}

function Host() {
  const [shown, setShown] = useState(true)
  return (
    <>
      <button type="button" onClick={() => setShown(false)}>Leave the page</button>
      <button type="button" onClick={() => setShown(true)}>Come back to the page</button>
      {shown && <ConnectionsPage />}
    </>
  )
}

const scripts = () => document.querySelectorAll(`script[src="${PLAID_SCRIPT_URL}"]`)

async function startAdd(choice: RegExp, person?: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'Add a login' }))
  fireEvent.click(screen.getByRole('radio', { name: choice }))
  if (person !== undefined) fireEvent.change(screen.getByLabelText('Whose login'), { target: { value: person } })
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
}

/** Add a bank login and finish Plaid's window with a sign-in at Example Bank. */
async function signIn(person?: string) {
  await startAdd(/A bank or credit card/, person)
  await waitFor(() => expect(opened).toHaveLength(1))
  opened[0].onSuccess('public-test', { institution: { institution_id: 'ins_1', name: 'Example Bank' } })
}

beforeEach(() => {
  clearSnapshots()
  resetPendingSignInForTests()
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
  resetPendingSignInForTests()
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

  it('names the institutions that already have a Plaid login once a Plaid choice is picked, and points to Reconnect', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      connections: [
        login({ id: 1, institution_name: 'First Example Bank' }),
        login({ id: 2, institution_name: 'Sample Credit Union', status: 'needs_reconnect' }),
        login({ id: 3, institution_name: 'Example Brokerage', provider: 'snaptrade' }),
        login({ id: 4, institution_name: 'First Example Bank' }),
        login({ id: 5, institution_name: 'Gone Example Bank', status: 'removed' }),
      ],
    }))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Add a login' }))
    const note = 'You already have Plaid logins at First Example Bank and Sample Credit Union. To fix one that stopped reading, use Reconnect on its row instead: that does not use a Plaid login.'
    expect(screen.queryByText(note)).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: /A bank or credit card/ }))
    expect(screen.getByText(note)).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: /An investment account/ }))
    expect(screen.getByText(note)).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: /A brokerage or retirement plan/ }))
    expect(screen.queryByText(note)).toBeNull()
  })

  it('names a single institution without a list', async () => {
    vi.mocked(fetchConnections).mockResolvedValue(overview({ connections: [login({ institution_name: 'First Example Bank' })] }))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Add a login' }))
    fireEvent.click(screen.getByRole('radio', { name: /A bank or credit card/ }))
    expect(screen.getByText(
      'You already have a Plaid login at First Example Bank. To fix one that stopped reading, use Reconnect on its row instead: that does not use a Plaid login.',
    )).toBeTruthy()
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

  it('holds a second login at one institution until the reader says, and posts again with confirm_duplicate', async () => {
    stubPlaid()
    vi.mocked(exchangePlaidToken)
      .mockRejectedValueOnce(new ApiError('Already linked', 409, 'duplicate_institution', { connection_id: 1 }))
      .mockResolvedValueOnce(login({ id: 6 }))
    mount()
    await signIn()
    const region = await screen.findByRole('region', { name: 'Sign-in not saved yet' })
    expect(within(region).getByText('You signed in at Example Bank, where you already have a login.')).toBeTruthy()
    expect(within(region).getByText('Saving it uses another of your 10 Plaid logins. Discarding it uses nothing.')).toBeTruthy()
    expect(within(region).getByRole('button', { name: 'Discard this sign-in' })).toBeTruthy()
    expect(exchangePlaidToken).toHaveBeenCalledTimes(1)
    fireEvent.click(within(region).getByRole('button', { name: 'Save it as another login' }))
    await waitFor(() => expect(exchangePlaidToken).toHaveBeenCalledTimes(2))
    expect(vi.mocked(exchangePlaidToken).mock.calls[1][0]).toEqual({
      public_token: 'public-test',
      institution_id: 'ins_1',
      institution_name: 'Example Bank',
      person_id: null,
      confirm_duplicate: true,
    })
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Sign-in not saved yet' })).toBeNull())
  })

  it('keeps the sign-in through Escape, a press outside, and the page leaving and coming back', async () => {
    stubPlaid()
    vi.mocked(exchangePlaidToken).mockRejectedValue(new ApiError('Request timed out', 0))
    const page = render(
      <MemoryRouter>
        <ToastProvider>
          <ConfirmProvider>
            <Host />
          </ConfirmProvider>
        </ToastProvider>
      </MemoryRouter>,
    )
    await signIn()
    const notSaved = 'You signed in at Example Bank, but the login is not saved yet. The request timed out.'
    expect(await screen.findByText(notSaved)).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.pointerDown(document.body)
    fireEvent.mouseDown(document.body)
    expect(screen.getByText(notSaved)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Leave the page' }))
    expect(screen.queryByText(notSaved)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Come back to the page' }))
    expect(await screen.findByText(notSaved)).toBeTruthy()
    expect(getPendingSignIn()?.state).toBe('failed')
    // Held in memory only: nothing is written where a later visitor could read it.
    expect(JSON.stringify({ ...localStorage })).not.toContain('public-test')
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('public-test')
    expect(window.location.href).not.toContain('public-test')
    page.unmount()
  })

  it('posts the same body again on Try saving again, without a second sign-in', async () => {
    stubPlaid()
    vi.mocked(exchangePlaidToken)
      .mockRejectedValueOnce(new ApiError('Bad gateway', 502))
      .mockRejectedValueOnce(new ApiError('Request failed', 0))
      .mockResolvedValueOnce(login({ id: 7, institution_name: 'Example Bank' }))
    mount()
    await signIn('2')
    expect(await screen.findByText(
      'You signed in at Example Bank, but the login is not saved yet. The server had a problem (HTTP 502).',
    )).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Try saving again' }))
    await waitFor(() => expect(exchangePlaidToken).toHaveBeenCalledTimes(2))
    fireEvent.click(await screen.findByRole('button', { name: 'Try saving again' }))
    await waitFor(() => expect(exchangePlaidToken).toHaveBeenCalledTimes(3))
    const calls = vi.mocked(exchangePlaidToken).mock.calls
    expect(calls[1][0]).toEqual(calls[0][0])
    expect(calls[2][0]).toEqual(calls[0][0])
    expect(calls[0][0]).toMatchObject({ person_id: 2, confirm_duplicate: false })
    expect(await screen.findByText('Linked Example Bank. Choose what each account fills.')).toBeTruthy()
    expect(getPendingSignIn()).toBeNull()
    expect(opened).toHaveLength(1)
    expect(createPlaidLinkToken).toHaveBeenCalledTimes(1)
  })

  it('says while a save is running, with nothing to press', async () => {
    stubPlaid()
    let answer: (value: ReturnType<typeof login>) => void = () => {}
    vi.mocked(exchangePlaidToken).mockReturnValue(new Promise((resolve) => { answer = resolve }))
    mount()
    await signIn()
    const region = await screen.findByRole('region', { name: 'Sign-in not saved yet' })
    expect(within(region).getByText('Saving your Example Bank login…')).toBeTruthy()
    expect(within(region).queryAllByRole('button')).toHaveLength(0)
    answer(login({ id: 9 }))
    expect(await screen.findByText('Linked Example Bank. Choose what each account fills.')).toBeTruthy()
  })

  it('a sentence that already ends in a full stop is not given a second', async () => {
    stubPlaid()
    vi.mocked(exchangePlaidToken).mockRejectedValue(
      new ApiError('Plaid could not be reached; try again in a minute.', 502, 'provider_unavailable'),
    )
    mount()
    await signIn()
    expect(await screen.findByText(
      'You signed in at Example Bank, but the login is not saved yet. Plaid could not be reached; try again in a minute.',
    )).toBeTruthy()
  })

  it.each([
    ['the limit', new ApiError('All 10 lifetime Plaid logins are used.', 409, 'plaid_limit_reached')],
    ['a refusal by Plaid', new ApiError('Plaid did not accept this sign-in.', 502, 'provider_error')],
    ['a refused body', new ApiError('That person is unknown.', 422)],
  ])('holds the sign-in after %s too, and says why', async (_what, refusal) => {
    stubPlaid()
    vi.mocked(exchangePlaidToken).mockRejectedValue(refusal)
    mount()
    await signIn()
    const region = await screen.findByRole('region', { name: 'Sign-in not saved yet' })
    expect(within(region).getByText(new RegExp(refusal.message.replace(/[.]/g, '\\.')))).toBeTruthy()
    expect(within(region).getByRole('button', { name: 'Try saving again' })).toBeTruthy()
    expect(within(region).getByRole('button', { name: 'Discard this sign-in' })).toBeTruthy()
  })

  it('treats a failed save as saved when the fresh overview shows the new login', async () => {
    stubPlaid()
    vi.mocked(exchangePlaidToken).mockRejectedValue(new ApiError('Request timed out', 0))
    mount()
    await screen.findByRole('button', { name: 'Add a login' })
    // The server saved it; only its answer was lost. The next read lists it.
    vi.mocked(fetchConnections).mockResolvedValue(overview({
      connections: [login(), login({ id: 11, institution_name: 'example bank' })],
    }))
    await signIn()
    expect(await screen.findByText('Linked Example Bank. Choose what each account fills.')).toBeTruthy()
    expect(getPendingSignIn()).toBeNull()
    expect(screen.queryByRole('region', { name: 'Sign-in not saved yet' })).toBeNull()
  })

  it('does not take a login that already existed at sign-in for the one just made', async () => {
    stubPlaid()
    vi.mocked(exchangePlaidToken).mockRejectedValue(new ApiError('Request timed out', 0))
    mount()
    await signIn()
    // Login 1 is Example Bank too, but it was there before the sign-in.
    await screen.findByRole('button', { name: 'Try saving again' })
    expect(fetchConnections).toHaveBeenCalledTimes(2)
    expect(getPendingSignIn()?.state).toBe('failed')
  })

  it('asks before discarding, keeps the sign-in when the question is dismissed, and drops it on Discard', async () => {
    stubPlaid()
    vi.mocked(exchangePlaidToken).mockRejectedValue(new ApiError('Request timed out', 0))
    mount()
    await signIn()
    const discard = await screen.findByRole('button', { name: 'Discard this sign-in' })
    fireEvent.click(discard)
    expect(await screen.findByText('Discard this sign-in?')).toBeTruthy()
    expect(screen.getByText(
      'Plaid counts a login only once it is saved, so discarding uses nothing. To link it later you would sign in again.',
    )).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByText('Discard this sign-in?')).toBeNull())
    expect(getPendingSignIn()).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Discard this sign-in' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(getPendingSignIn()).toBeNull())
    expect(screen.queryByRole('region', { name: 'Sign-in not saved yet' })).toBeNull()
    expect(exchangePlaidToken).toHaveBeenCalledTimes(1)
  })

  it('keeps Add a login quiet while a sign-in is held, and guards a page reload', async () => {
    stubPlaid()
    vi.mocked(exchangePlaidToken).mockRejectedValue(new ApiError('Request timed out', 0))
    mount()
    await signIn()
    await screen.findByRole('button', { name: 'Try saving again' })
    const add = screen.getByRole('button', { name: 'Add a login' })
    expect(add.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(add)
    expect(screen.queryByRole('dialog', { name: 'Add a login' })).toBeNull()
    const leaving = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leaving)
    expect(leaving.defaultPrevented).toBe(true)
    resetPendingSignInForTests()
    const after = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(after)
    expect(after.defaultPrevented).toBe(false)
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

  it('says the error Plaid closed with, and posts nothing', async () => {
    stubPlaid()
    mount()
    await startAdd(/A bank or credit card/)
    await waitFor(() => expect(opened).toHaveLength(1))
    opened[0].onExit({ error_code: 'INSTITUTION_DOWN', display_message: 'This bank is not answering right now.' }, {})
    expect(await screen.findByText('Plaid closed without linking: This bank is not answering right now.')).toBeTruthy()
    expect(exchangePlaidToken).not.toHaveBeenCalled()
  })

  it('says nothing when the reader simply closes Plaid', async () => {
    stubPlaid()
    mount()
    await startAdd(/A bank or credit card/)
    await waitFor(() => expect(opened).toHaveLength(1))
    opened[0].onExit(null, {})
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add a login' }).getAttribute('aria-busy')).not.toBe('true'))
    expect(screen.queryByText(/Plaid closed without linking/)).toBeNull()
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
  it('asks for the portal with this server’s Connections page, sets the flag and leaves', async () => {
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
    expect(snaptradePortal).toHaveBeenCalledWith({ return_url: 'http://localhost:3000/connections' })
    expect(JSON.parse(sessionStorage.getItem(RETURNING_KEY) as string)).toMatchObject({ kind: 'add' })
  })

  it('refuses a portal address that is not https, and stays', async () => {
    const assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, origin: 'http://localhost:3000', assign })
    vi.mocked(snaptradePortal).mockResolvedValue({ redirect_uri: 'http://portal.example.test/connect' })
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Add a login' }))
    fireEvent.click(screen.getByRole('radio', { name: /A brokerage or retirement plan/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByText('SnapTrade’s page did not have a secure address, so the dashboard did not go there.')).toBeTruthy()
    expect(assign).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(RETURNING_KEY)).toBeNull()
  })

  it('reconciles once on the way back and says what arrived', async () => {
    vi.mocked(reconcileSnaptrade).mockResolvedValue({ added: 1, already_linked: null, connections: [] })
    mount({ kind: 'add' })
    expect(await screen.findByText('1 new login arrived from SnapTrade. Choose what each account fills.')).toBeTruthy()
    expect(reconcileSnaptrade).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(fetchConnections).toHaveBeenCalledTimes(2))
  })

  it.each([
    ['reading again', login({ id: 4, provider: 'snaptrade', institution_name: 'Example Brokerage' }), 'Checked the Example Brokerage login. Reading daily.'],
    ['still needing a sign-in', login({ id: 4, provider: 'snaptrade', institution_name: 'Example Brokerage', status: 'needs_reconnect' }), 'Checked the Example Brokerage login. Needs you to sign in again.'],
  ])('back from a reconnect, says what the login now says (%s), never that nothing arrived', async (_what, after, said) => {
    vi.mocked(reconcileSnaptrade).mockResolvedValue({ added: 0, already_linked: null, connections: [] })
    vi.mocked(fetchConnections).mockResolvedValue(overview({ connections: [after] }))
    mount({ kind: 'reconnect', connectionId: 4 })
    expect(await screen.findByText(said)).toBeTruthy()
    expect(screen.queryByText('No new logins arrived from SnapTrade')).toBeNull()
  })

  it('back from a reconnect of a login it cannot find, says a neutral sentence', async () => {
    vi.mocked(reconcileSnaptrade).mockResolvedValue({ added: 0, already_linked: null, connections: [] })
    mount({ kind: 'reconnect', connectionId: 99 })
    expect(await screen.findByText('Checked your SnapTrade logins.')).toBeTruthy()
    expect(screen.queryByText('No new logins arrived from SnapTrade')).toBeNull()
  })

  it('checks for new logins by hand from the title row’s kebab', async () => {
    vi.mocked(reconcileSnaptrade).mockResolvedValue({ added: 0, already_linked: null, connections: [] })
    mount()
    const menu = await screen.findByRole('group', { name: 'More actions for Connections' })
    fireEvent.click(within(menu).getByRole('button', { name: 'Check for new logins' }))
    expect(await screen.findByText('No new logins arrived from SnapTrade')).toBeTruthy()
    expect(reconcileSnaptrade).toHaveBeenCalledTimes(1)
  })
})

describe('Back from SnapTrade’s portal, with its answer in the address (§11.3)', () => {
  const HELD = login({ id: 4, provider: 'snaptrade', institution_name: 'Example Brokerage' })
  const AGAIN =
    'SnapTrade signed in to the Example Brokerage login you already have, so nothing new was added. To add a different Example Brokerage login, sign out of Example Brokerage in this browser first, then add the login again.'
  const REFUSED = 'SnapTrade came back without signing in: it did not accept the sign-in link (code 1012). Try again.'
  const address = () => screen.getByTestId('address').textContent

  it('says on the page which login SnapTrade signed in to again, until it is dismissed', async () => {
    vi.mocked(reconcileSnaptrade).mockResolvedValue({ added: 0, already_linked: 4, connections: [] })
    vi.mocked(fetchConnections).mockResolvedValue(overview({ connections: [HELD] }))
    mount({ kind: 'add' }, '/connections?status=SUCCESS&connection_id=conn-1')
    const note = (await screen.findByText(AGAIN)).closest('.error-banner') as HTMLElement
    // On the page, not a toast that is gone in seconds; and the portal's own id went with the ask.
    expect(note).toBeTruthy()
    expect(reconcileSnaptrade).toHaveBeenCalledWith('conn-1')
    expect(screen.queryByText('No new logins arrived from SnapTrade')).toBeNull()
    // Read once and dropped: a reload or Back says nothing twice.
    expect(address()).toBe('/connections')
    fireEvent.click(within(note).getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText(AGAIN)).toBeNull()
  })

  it('says nothing arrived when the login SnapTrade named is not one of the reader’s', async () => {
    vi.mocked(reconcileSnaptrade).mockResolvedValue({ added: 0, already_linked: 99, connections: [] })
    vi.mocked(fetchConnections).mockResolvedValue(overview({ connections: [HELD] }))
    mount({ kind: 'add' }, '/connections?status=SUCCESS&connection_id=conn-1')
    expect(await screen.findByText('No new logins arrived from SnapTrade')).toBeTruthy()
    expect(document.querySelector('.error-banner')).toBeNull()
  })

  it('says what arrived, not a login already held, when the sign-in made a new one', async () => {
    vi.mocked(reconcileSnaptrade).mockResolvedValue({ added: 1, already_linked: null, connections: [] })
    mount({ kind: 'add' }, '/connections?status=SUCCESS&connection_id=conn-2')
    expect(await screen.findByText('1 new login arrived from SnapTrade. Choose what each account fills.')).toBeTruthy()
    expect(reconcileSnaptrade).toHaveBeenCalledWith('conn-2')
    expect(document.querySelector('.error-banner')).toBeNull()
  })

  it.each([
    ['a trip it remembers', { kind: 'add' } as Returning],
    ['a trip it no longer remembers', null],
  ])('says a sign-in the portal ended on an error, and asks SnapTrade nothing (%s)', async (_what, returning) => {
    mount(returning, '/connections?status=ERROR&status_code=400&error_code=1012')
    const note = (await screen.findByText(REFUSED)).closest('.error-banner')
    expect(note).toBeTruthy()
    expect(reconcileSnaptrade).not.toHaveBeenCalled()
    expect(address()).toBe('/connections')
  })

  it('reads the logins after a sign-in that finished, even from a trip it no longer remembers', async () => {
    vi.mocked(reconcileSnaptrade).mockResolvedValue({ added: 1, already_linked: null, connections: [] })
    mount(null, '/connections?status=SUCCESS&connection_id=conn-2')
    expect(await screen.findByText('1 new login arrived from SnapTrade. Choose what each account fills.')).toBeTruthy()
    expect(reconcileSnaptrade).toHaveBeenCalledTimes(1)
    expect(reconcileSnaptrade).toHaveBeenCalledWith('conn-2')
    expect(address()).toBe('/connections')
  })

  it('back from a reconnect, still says what the login now says', async () => {
    vi.mocked(reconcileSnaptrade).mockResolvedValue({ added: 0, already_linked: 4, connections: [] })
    vi.mocked(fetchConnections).mockResolvedValue(overview({ connections: [HELD] }))
    mount({ kind: 'reconnect', connectionId: 4 }, '/connections?status=SUCCESS&connection_id=conn-1')
    expect(await screen.findByText('Checked the Example Brokerage login. Reading daily.')).toBeTruthy()
    expect(document.querySelector('.error-banner')).toBeNull()
  })

  it('a portal left part-way is asked about as before, and its word leaves the address', async () => {
    vi.mocked(reconcileSnaptrade).mockResolvedValue({ added: 0, already_linked: null, connections: [] })
    mount({ kind: 'add' }, '/connections?status=ABANDONED')
    expect(await screen.findByText('No new logins arrived from SnapTrade')).toBeTruthy()
    expect(reconcileSnaptrade).toHaveBeenCalledWith(null)
    expect(address()).toBe('/connections')
  })

  it('leaves alone an address that is not the portal’s', async () => {
    mount(null, '/connections?status=other&connection_id=conn-1')
    await screen.findByRole('button', { name: 'Add a login' })
    expect(reconcileSnaptrade).not.toHaveBeenCalled()
    expect(address()).toBe('/connections?status=other&connection_id=conn-1')
  })

  it('drops what it said when another link starts', async () => {
    vi.mocked(reconcileSnaptrade).mockResolvedValue({ added: 0, already_linked: null, connections: [] })
    mount(null, '/connections?status=ERROR&status_code=400&error_code=1012')
    await screen.findByText(REFUSED)
    const menu = await screen.findByRole('group', { name: 'More actions for Connections' })
    fireEvent.click(within(menu).getByRole('button', { name: 'Check for new logins' }))
    expect(await screen.findByText('No new logins arrived from SnapTrade')).toBeTruthy()
    expect(screen.queryByText(REFUSED)).toBeNull()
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

  it.each([
    ['still needs a sign-in', login({ status: 'needs_reconnect' }), 'Example Bank still needs attention: Needs you to sign in again.'],
    ['could not be read', login({ status: 'error', status_detail: 'The bank did not answer.' }), 'Example Bank still needs attention: Could not be read: The bank did not answer.'],
  ])('says what the login says when it %s after a reconnect, never “Reconnected”', async (_what, after, said) => {
    stubPlaid()
    vi.mocked(fetchConnections).mockResolvedValue(overview({ connections: [login({ status: 'needs_reconnect' })] }))
    vi.mocked(refreshConnection).mockResolvedValue(after)
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect Example Bank' }))
    await waitFor(() => expect(opened).toHaveLength(1))
    opened[0].onSuccess('public-update', { institution: null })
    expect(await screen.findByText(said)).toBeTruthy()
    expect(screen.queryByText(/Reconnected/)).toBeNull()
    expect(screen.queryByText('Example Bank is reading again')).toBeNull()
    await waitFor(() => expect(fetchConnections).toHaveBeenCalledTimes(2))
  })

  it('reads the card again when the read after a reconnect fails', async () => {
    stubPlaid()
    vi.mocked(fetchConnections).mockResolvedValue(overview({ connections: [login({ status: 'needs_reconnect' })] }))
    vi.mocked(refreshConnection).mockRejectedValue(new ApiError('Request timed out', 0))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect Example Bank' }))
    await waitFor(() => expect(opened).toHaveLength(1))
    opened[0].onSuccess('public-update', { institution: null })
    expect(await screen.findByText('the request timed out')).toBeTruthy()
    await waitFor(() => expect(fetchConnections).toHaveBeenCalledTimes(2))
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
    expect(snaptradePortal).toHaveBeenCalledWith({ return_url: 'http://localhost:3000/connections', connection_id: 4 })
    expect(JSON.parse(sessionStorage.getItem(RETURNING_KEY) as string)).toMatchObject({ kind: 'reconnect', connection_id: 4 })
  })
})
