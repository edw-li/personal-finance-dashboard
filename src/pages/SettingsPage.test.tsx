import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import type {
  AccountOut,
  AppSettingsOut,
  ImportReport,
  ImportSheetReport,
  LimitsOut,
  PersonOut,
  SnapshotEntry,
  SystemStatus,
} from '../types/api'
import SettingsPage from './SettingsPage'
import ToastProvider from '../components/ToastProvider'
import { ConfirmProvider } from '../components/feedback/confirm'
import { expectInDocumentOrder } from '../testing/domOrder'
import { resetWarmForTests } from '../components/settings/settingsPrefetch'

// Four api modules, all stubbed. No EChart mock here: this page draws nothing, so the
// house's never-render-echarts-in-jsdom rule has nothing to catch.
vi.mock('../api/settings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/settings')>()),
  fetchAppSettings: vi.fn(),
  putAppSettings: vi.fn(),
}))
vi.mock('../api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/auth')>()),
  changePassword: vi.fn(),
}))
vi.mock('../api/importer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/importer')>()),
  importXlsx: vi.fn(),
}))
vi.mock('../api/system', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/system')>()),
  fetchSystemStatus: vi.fn(),
}))
// The System card's freshness row rides the same all-or-nothing read as its status rows
// (honest-numbers spec §3), so this file arms both or the card banners instead of rendering.
vi.mock('../api/coverage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/coverage')>()),
  fetchCoverage: vi.fn(),
}))
// PlanAssumptionsCard reads the paycheck profiles for its employer-match summary
// (2026-09-06 spec §3.3); unmocked it would make a real network call from every test here
// and banner the failure instead of rendering the card the order suite looks for.
vi.mock('../api/paycheck', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/paycheck')>()),
  fetchProfiles: vi.fn(),
}))
// The three management cards each own a fetch of their own; unmocked, they would make real
// network calls from every test in this file.
vi.mock('../api/household', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/household')>()),
  fetchHousehold: vi.fn(),
  createPerson: vi.fn(),
  updatePerson: vi.fn(),
  putMarriageDate: vi.fn(),
}))
vi.mock('../api/netWorth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/netWorth')>()),
  fetchAccounts: vi.fn(),
  createAccount: vi.fn(),
  updateAccount: vi.fn(),
  deleteAccount: vi.fn(),
}))
vi.mock('../api/spending', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/spending')>()),
  fetchCategories: vi.fn(),
  createCategory: vi.fn(),
  updateCategory: vi.fn(),
  deleteCategory: vi.fn(),
}))
// AccountsCard's Portfolio-accounts table owns a fetch of its own; unmocked it would make
// a real network call from every test in this file (and banner its failure).
vi.mock('../api/portfolio', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/portfolio')>()),
  fetchPortfolioAccounts: vi.fn(),
  patchPortfolioAccount: vi.fn(),
}))
// The Assistant card owns a fetch of its own (2026-09-01 spec §10); unmocked it would make
// a real network call from every test in this file and banner the failure — a SECOND
// "Retry" button on a page whose own retry test asks for that name.
vi.mock('../api/assistant', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/assistant')>()),
  fetchAssistantSettings: vi.fn(),
  putAssistantSettings: vi.fn(),
  fetchAssistantModels: vi.fn(),
}))
// LimitsCard owns a mount fetch too, and it was the one card left unmocked: the real
// request rejected on its own schedule, so 'banners a failed load and refetches on Retry'
// intermittently found the card's banner as a second role="alert" (and a second "Retry")
// on cold runs. Its own behaviour is pinned in LimitsCard.test.tsx; this file only needs
// the fetch answered so the card settles.
vi.mock('../api/limits', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/limits')>()),
  fetchLimits: vi.fn(),
  putLimits: vi.fn(),
  cloneLimits: vi.fn(),
}))
// The Backups, Restore, Health and Activity cards (2026-09-03 data-lifecycle spec §7–§9, §11)
// each own a fetch; unmocked they would hit the network from every test in this file.
vi.mock('../api/lifecycle', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/lifecycle')>()),
  fetchSnapshots: vi.fn(),
  fetchRestorePoints: vi.fn(),
  createSnapshot: vi.fn(),
  restoreUpload: vi.fn(),
  restoreStored: vi.fn(),
  fetchActivity: vi.fn(),
  fetchActivityRun: vi.fn(),
  undoBatch: vi.fn(),
  fetchHealth: vi.fn(),
}))
import { createSnapshot, fetchRestorePoints, fetchSnapshots } from '../api/lifecycle'
// CalendarFeedCard owns a mount fetch of its own, for the same reason as the cards above:
// unmocked it would make a real network call from every test here and banner the failure as
// a second role="alert". Its own behaviour is pinned in CalendarFeedCard.test.tsx.
vi.mock('../api/calendarFeed', () => ({
  fetchFeedTokens: vi.fn().mockResolvedValue([]),
  createFeedToken: vi.fn(),
  revokeFeedToken: vi.fn(),
  feedUrl: (token: string) => `http://localhost/api/v1/calendar/feed.ics?token=${token}`,
}))
// The Account connections card (2026-12-17 spec §11) owns a mount fetch too; unmocked it would reach
// the network from every Integrations test here. Its own behaviour is pinned in ConnectionsCard.test.tsx.
vi.mock('../api/connections', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/connections')>()),
  fetchConnections: vi.fn(),
  reconcileSnaptrade: vi.fn(),
}))
import { fetchAssistantSettings } from '../api/assistant'
import { fetchConnections, reconcileSnaptrade } from '../api/connections'
import { changePassword } from '../api/auth'
import { createPerson, fetchHousehold } from '../api/household'
import { importXlsx } from '../api/importer'
import { fetchActivity, fetchHealth } from '../api/lifecycle'
import { fetchLimits } from '../api/limits'
import { fetchAccounts } from '../api/netWorth'
import { fetchProfiles } from '../api/paycheck'
import { fetchPortfolioAccounts } from '../api/portfolio'
import { fetchAppSettings, putAppSettings } from '../api/settings'
import { fetchCategories } from '../api/spending'
import { fetchCoverage } from '../api/coverage'
import { fetchSystemStatus } from '../api/system'

// A promise this file settles by hand — the only way to look at the page while a request
// is still in flight (TaxesPage.test.tsx's helper).
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

// What the column holds: pydantic serializes Decimal as a JSON STRING, and swr_pct is the
// quantized FRACTION (0.045 = 4.5 % a year).
const SETTINGS: AppSettingsOut = {
  swr_pct: '0.045000',
  espp_ticker: 'NVDA',
  price_refresh_cron: '10 13 * * mon-fri',
  calendar_update_due_day: 1,
  espp_discount_pct: '0.150000',
}

// Quiet system payload — the card's rendering details are pinned in SystemCard.test.tsx;
// this file only needs the fetch answered so the card settles.
const SYSTEM: SystemStatus = {
  prices: { last: null, next_run_at: null, scheduler_running: false },
  database: { size_bytes: 1024, alembic_head: null },
  backup: null,
  environment: 'dev',
}

const currentPwBox = () => screen.getByLabelText('Current password') as HTMLInputElement
const newPwBox = () => screen.getByLabelText('New password') as HTMLInputElement
const confirmPwBox = () => screen.getByLabelText('Confirm new password') as HTMLInputElement
// Named by a prefix that survives the busy label swap ('Save assumptions' -> 'Saving…',
// 'Change password' -> 'Changing…'), so the in-flight tests can still find the button.
// The password one is ANCHORED at both ends: the card's ⓘ hint is a button whose aria-label
// ("Changes your login password…") is a name too, and a bare /^chang/i now matches both.
// Anchored at BOTH ends, like pwButton and dryButton: the management cards below render
// "Save marriage date", "Save name", "Save account", "Save category" and "Save schedule",
// and a bare /^sav/i now matches all of them.
const saveButton = () =>
  screen.getByRole('button', { name: /^sav(e assumptions|ing…)$/i }) as HTMLButtonElement
const pwButton = () =>
  screen.getByRole('button', { name: /^chang(e password|ing…)$/i }) as HTMLButtonElement
const type = (box: HTMLInputElement, value: string) =>
  fireEvent.change(box, { target: { value } })

function fillPasswords(current: string, next: string, confirm: string) {
  type(currentPwBox(), current)
  type(newPwBox(), next)
  type(confirmPwBox(), confirm)
}

// --- import card ---

// The nine keys report.SHEET_KEYS always sends — every sheet is present even when clean,
// which is exactly what the card's "list only what changed" filter has to survive.
const SHEET_KEYS = [
  'reference_data',
  'positions',
  'portfolio',
  'net_worth',
  'spending',
  'taxes',
  'espp',
  'paycheck',
  'focal_history',
] as const

const CLEAN_SHEET: ImportSheetReport = {
  entities: {},
  warnings: [],
  errors: [],
  samples: [],
  samples_truncated: 0,
}

// `applied` picks the pair the server sends together: a dry run is (dry_run, !applied) and
// a real one is (!dry_run, applied) — the card arms Apply off the FORMER only.
function makeReport(
  patches: Record<string, Partial<ImportSheetReport>> = {},
  applied = false,
): ImportReport {
  const sheets: Record<string, ImportSheetReport> = {}
  for (const key of SHEET_KEYS) sheets[key] = { ...CLEAN_SHEET }
  for (const [key, patch] of Object.entries(patches)) sheets[key] = { ...CLEAN_SHEET, ...patch }
  return { dry_run: !applied, applied, sheets }
}

const SPENDING_DIFF = {
  spending: {
    entities: { transaction: { creates: 2, updates: 1, skips: 3, deletes: 0 } },
    warnings: ['row 12: unmapped category "Misc"'],
    samples: ['2024-03-02 Groceries 84.20 -> 84.02', '2024-03-05 new: Gas 51.00'],
    samples_truncated: 7,
  },
}

const STALE_FILE_HINT = 'If you changed the workbook after choosing it, pick the file again.'
// Not "This cannot be undone" any more (2026-09-23 spec §B3): the apply saves a restore point
// first, and the sentence points at the control that restores it. Comp reviews and paycheck
// profiles are create-only since the 2026-12-06 comp review spec (§7), so it says they are kept.
// The import writes each sheet-covered year's Single deductions & credits too (2026-12-07
// filing-status spec §13), so it names them beside the taxes inputs and brackets — and, since
// the brackets it writes are Single's alone, "Single" qualifies both.
const CLOBBER_WARNING =
  'Apply this workbook to the live database? Sheet values overwrite imported rows — ' +
  'taxes inputs, and the Single brackets and deductions & credits, you edited in the UI for ' +
  'sheet-covered years WILL be reset to the sheet. Comp reviews and paycheck profiles you ' +
  'already have are never overwritten (the report lists any differences). A restore point ' +
  'of your current data is saved first — you can roll back from Settings › Data › Restore.'
const APPLIED_NOTE = 'Other pages load the new data on their next visit.'

const xlsx = (name = 'finances.xlsx') => new File(['xlsx bytes'], name)
const fileBox = () => screen.getByLabelText('Workbook (.xlsx)') as HTMLInputElement
// Prefix-stable like the two above, so the in-flight labels ('Dry run…', 'Applying…')
// answer to the same query as the idle ones. Dry run is anchored at both ends for the same
// reason as pwButton: the card's ⓘ hint aria-label also opens "Dry run …".
// Scoped to the import card: the Restore card below (2026-09-03 data-lifecycle spec §7)
// carries a Dry run button of its own, so a page-wide query now finds two.
const importCard = () => document.getElementById('import') as HTMLElement
const dryButton = () =>
  within(importCard()).getByRole('button', { name: /^dry run…?$/i }) as HTMLButtonElement
const applyButton = () => screen.getByRole('button', { name: /^appl/i }) as HTMLButtonElement
// jsdom has no file picker: the change event carries the File list itself.
const pick = (file: File) => fireEvent.change(fileBox(), { target: { files: [file] } })

// Default "yes" keeps jsdom's unimplemented window.confirm out of every other test in the
// file; only the decline test flips it (BracketsEditor.test.tsx's arrangement).

const ME: PersonOut = { id: 1, name: 'Me', is_primary: true }
const CHECKING: AccountOut = {
  id: 10,
  name: 'Joint Checking',
  slug: 'joint-checking',
  group: 'cash',
  sort_order: 1,
  is_active: true,
  is_component: false,
  parent_account_id: null,
  person_id: null,
}

// jsdom has no ResizeObserver (EChart.test.tsx carries the same note); the anchored arrival
// watches the page while the cards above it are still growing. The instances are kept so a
// test can fire one and see what the page does about it.
type ObserverRecord = { fire: () => void; disconnected: boolean; targets: Element[] }
const resizeObservers: ObserverRecord[] = []
/** The page's arrival chase, told apart from PageFrame's --sticky-inset observer by WHAT it
 *  watches rather than by the order the two effects happen to run in. */
const bodyObserver = () => resizeObservers.find((o) => o.targets.includes(document.body))

beforeEach(() => {
  resetWarmForTests()
  resizeObservers.length = 0
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly record: ObserverRecord
      constructor(callback: () => void) {
        this.record = { fire: callback, disconnected: false, targets: [] }
        resizeObservers.push(this.record)
      }
      observe(target: Element) {
        this.record.targets.push(target)
      }
      unobserve() {}
      disconnect() {
        this.record.disconnected = true
      }
    },
  )
  vi.mocked(fetchAppSettings).mockResolvedValue(SETTINGS)
  vi.mocked(putAppSettings).mockResolvedValue(SETTINGS)
  vi.mocked(changePassword).mockResolvedValue(undefined)
  vi.mocked(importXlsx).mockResolvedValue(makeReport())
  vi.mocked(fetchSystemStatus).mockResolvedValue(SYSTEM)
  vi.mocked(fetchCoverage).mockResolvedValue({ balances: [], spending: [], net_pay: [] })
  // Empty volume: the Backups card settles into its own empty note without adding a row,
  // a link or a banner to any of this file's queries.
  vi.mocked(fetchSnapshots).mockResolvedValue([])
  // No restore points either (2026-09-23 spec §B3): the Backups and Restore cards read both lists.
  vi.mocked(fetchRestorePoints).mockResolvedValue([])
  vi.mocked(fetchHousehold).mockResolvedValue({ people: [ME], marriage_date: null })
  // No profile: the Plan assumptions card settles into "no paycheck profile yet" without
  // adding a row, a link or a banner to any of this file's queries.
  vi.mocked(fetchProfiles).mockResolvedValue([])
  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING])
  vi.mocked(fetchPortfolioAccounts).mockResolvedValue([])
  vi.mocked(fetchCategories).mockResolvedValue([])
  // No definitions: the card settles into its (empty) form without adding boxes or a
  // banner to any of this file's queries.
  vi.mocked(fetchLimits).mockResolvedValue({ year: new Date().getFullYear(), items: [] })
  vi.mocked(fetchAssistantSettings).mockResolvedValue({
    key: { configured: true, source: 'env' },
    default_model: 'kimi-k3',
  })
  // Empty answers: neither card adds a row, a banner or a button to this file's queries.
  vi.mocked(fetchActivity).mockResolvedValue({ entries: [], next_before: null })
  vi.mocked(fetchHealth).mockResolvedValue({ checked_at: '2026-09-04T09:00:00+00:00', checks: [] })
  // Not set up on this server: the card settles into its one paragraph without a button or a banner.
  vi.mocked(fetchConnections).mockResolvedValue({
    providers: { plaid: { configured: false, environment: 'production', items_used: 0, items_limit: 10, missing: ['PLAID_CLIENT_ID'] }, snaptrade: { configured: false, missing: [] } },
    auto_record: true, connections: [], coverage: [],
    counts: { accounts: 0, synced: 0, estimated: 0, rule: 0, manual: 0 },
    last_run: null, runs: [], next_run_at: null, scheduler_running: false,
  })
  vi.mocked(reconcileSnaptrade).mockResolvedValue({ added: 0, connections: [] })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

// A router, always: the page reads location.hash to answer the palette's anchored arrivals
// (/settings#limits), and the app never renders it outside one.
const renderPage = (section = 'household') =>
  render(
    <MemoryRouter initialEntries={[`/settings?section=${section}`]}>
      <ConfirmProvider><SettingsPage /></ConfirmProvider>
    </MemoryRouter>,
  )

// What is LEFT of the old app-settings describe: the page's own lifecycle. The three boxes
// and their PUT moved to PlanAssumptionsCard (2026-09-06 spec §3.3) and are pinned there;
// this page reads /settings for one reason only — it is the gate the cards mount behind.
describe('SettingsPage — lifecycle', () => {
  it('loads each task only when first opened and retains visited cards', async () => {
    renderPage()
    await waitFor(() => expect(document.getElementById('accounts')).not.toBeNull())
    expect(vi.mocked(fetchAppSettings)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetchProfiles)).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('tab', { name: 'Planning' }))
    await screen.findByRole('region', { name: 'Plan assumptions' })
    await waitFor(() => expect(vi.mocked(fetchAppSettings)).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('tab', { name: 'Integrations' }))
    // Account connections leads the Integrations list (2026-12-17 spec §11), so it is the one shown.
    await screen.findByRole('region', { name: 'Account connections' })
    await waitFor(() => expect(vi.mocked(fetchAppSettings)).toHaveBeenCalledTimes(4))
    fireEvent.click(screen.getByRole('tab', { name: 'Planning' }))
    expect(screen.getByRole('region', { name: 'Plan assumptions' })).toBeTruthy()
    expect(vi.mocked(fetchAppSettings)).toHaveBeenCalledTimes(4)
    // The balance-suggestions mapping card was removed end to end (spec §5.2 amendment).
    expect(screen.queryByText(/Balance suggestions/)).toBeNull()
  })

  it('ghosts the page through the frame while the FIRST load is in flight', async () => {
    const gate = deferred<AppSettingsOut>()
    vi.mocked(fetchAppSettings).mockReturnValue(gate.promise)
    renderPage('planning')

    // The frame owns the title row and the lifecycle now: what used to be a lone "Loading…"
    // paragraph is the skeleton's visually-hidden status line over four ghost cards.
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy()
    expect(screen.getByText('Loading…')).toBeTruthy()
    // Four ghosts, the Household section's shape at the heights its loaded cards stand at
    // (2026-09-13 spec §9 skeleton parity; re-measured for the 2026-12-08 manage tabs redesign):
    // Household 4 beside Portfolio accounts 8, then Spending categories 12 and Accounts 12.
    const ghosts = [...document.querySelectorAll<HTMLElement>('.page-skeleton .card')]
    expect(ghosts.map((card) => card.className)).toEqual(['card span-4', 'card span-8', 'card span-12', 'card span-12'])
    expect(ghosts.map((card) => card.querySelector<HTMLElement>('.skeleton-body')?.style.height)).toEqual([
      '278px',
      '464px',
      '508px',
      '508px',
    ])
    expect(screen.queryByRole('region', { name: 'Plan assumptions' })).toBeNull()

    gate.resolve(SETTINGS)
    expect(await screen.findByRole('region', { name: 'Plan assumptions' })).toBeTruthy()
    expect(document.querySelector('.page-skeleton')).toBeNull()
  })

  it('offers Retry on the first-failure banner, under a name of its own', async () => {
    vi.mocked(fetchAppSettings).mockRejectedValue(new ApiError('settings unavailable', 503))
    renderPage()

    const banner = await screen.findByRole('alert')
    expect(banner.textContent).toContain("Couldn't load settings — the server had a problem (HTTP 503)")
    // Bare: "Showing earlier data" would be a claim about cards that never arrived.
    expect(banner.textContent).not.toContain('Showing earlier data')
    // Named for the fetch it repeats, because the cards below own Retry buttons of their
    // own once they are on screen (SystemCard, Limits, Assistant).
    const retry = screen.getByRole('button', { name: 'Retry loading settings' })
    expect(banner.contains(retry)).toBe(true)
    expect(retry.textContent).toBe('Retry')
  })

  it('banners a failed load and refetches on Retry', async () => {
    const second = deferred<AppSettingsOut>()
    vi.mocked(fetchAppSettings)
      .mockRejectedValueOnce(new ApiError('settings unavailable', 503))
      .mockReturnValue(second.promise)
    renderPage('planning')

    // The frame is ready (the Appearance card needs no network), so the failure arrives as
    // a plain banner above the grid — nothing is on screen for it to be stale over.
    expect(await screen.findByText(/Couldn't load settings/)).toBeTruthy()
    // A FIRST load that failed knows nothing about the stored settings, and a card seeded
    // with blanks would offer to save them (PortfolioPage's null-holdings rule).
    expect(screen.queryByRole('region', { name: 'Plan assumptions' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Retry loading settings' }))
    // The retry takes the error with it, so the frame drops back to its skeleton: a banner
    // left standing over a page that is trying again says nothing is happening.
    expect(screen.getByText('Loading…')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()

    second.resolve(SETTINGS)
    expect(await screen.findByRole('region', { name: 'Plan assumptions' })).toBeTruthy()
    // The page's failed load and retry, followed by the opened Planning card's read.
    await waitFor(() => expect(vi.mocked(fetchAppSettings)).toHaveBeenCalledTimes(3))
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('SettingsPage — password', () => {
  it('refuses a new/confirm mismatch without spending a request', async () => {
    renderPage('account')
    fireEvent.click(await screen.findByRole('button', { name: 'Change password' }))
    await screen.findByLabelText('Current password')

    fillPasswords('old-pw', 'new-pw-12345', 'new-pw-12346')
    fireEvent.click(pwButton())

    expect(await screen.findByText('New passwords do not match.')).toBeTruthy()
    expect(vi.mocked(changePassword)).not.toHaveBeenCalled()
  })

  it('changes the password, clears all three boxes and says so', async () => {
    renderPage('account')
    fireEvent.click(await screen.findByRole('button', { name: 'Change password' }))
    await screen.findByLabelText('Current password')

    fillPasswords('old-pw', 'new-pw-12345', 'new-pw-12345')
    fireEvent.click(pwButton())

    await waitFor(() =>
      expect(vi.mocked(changePassword)).toHaveBeenCalledWith('old-pw', 'new-pw-12345'),
    )
    expect(await screen.findByText(/^Saved/)).toBeTruthy()
    // What the change DOES is said once, in the heading's (i) (2026-09-13 spec §14, audit S-11):
    // the note under the form repeated that sentence word for word.
    expect(screen.queryByText('Other devices are signed out; this one stays signed in.')).toBeNull()
    expect(screen.getByRole('button', { name: /^About Changes your login password/ })).toBeTruthy()
    // Nothing typed here may stay on screen after it has been used.
    expect(currentPwBox().value).toBe('')
    expect(newPwBox().value).toBe('')
    expect(confirmPwBox().value).toBe('')
  })

  it('renders a rejected password change verbatim and keeps the boxes', async () => {
    vi.mocked(changePassword).mockRejectedValue(new ApiError('Current password is incorrect', 400))
    renderPage('account')
    fireEvent.click(await screen.findByRole('button', { name: 'Change password' }))
    await screen.findByLabelText('Current password')

    fillPasswords('wrong-pw', 'new-pw-12345', 'new-pw-12345')
    fireEvent.click(pwButton())

    expect(await screen.findByText('Current password is incorrect')).toBeTruthy()
    // Only a SUCCESS clears: retyping a correct new password to fix a wrong current one
    // would be a punishment for the server's answer.
    expect(newPwBox().value).toBe('new-pw-12345')
    expect(screen.queryByText(/^Saved/)).toBeNull()
  })

  it('disables each submit while its OWN request is in flight', async () => {
    const put = deferred<AppSettingsOut>()
    const change = deferred<void>()
    vi.mocked(putAppSettings).mockReturnValue(put.promise)
    vi.mocked(changePassword).mockReturnValue(change.promise)
    renderPage('planning')
    await screen.findByLabelText('Withdrawal rate (% / year)')

    fireEvent.change(screen.getByLabelText('Withdrawal rate (% / year)'), { target: { value: '5' } })
    fireEvent.click(saveButton())
    await waitFor(() => expect(saveButton().getAttribute('aria-busy') === 'true').toBe(true))
    // Two cards, two flags: a settings save must not lock the password form.
    fireEvent.click(screen.getByRole('tab', { name: 'Account' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Change password' }))
    await screen.findByLabelText('Current password')
    expect(pwButton().getAttribute('aria-busy') === 'true').toBe(false)
    await act(async () => {
      put.resolve(SETTINGS)
    })
    fireEvent.click(screen.getByRole('tab', { name: 'Planning' }))
    await waitFor(() => expect(saveButton().getAttribute('aria-busy') === 'true').toBe(false))

    fireEvent.click(screen.getByRole('tab', { name: 'Account' }))
    fillPasswords('old-pw', 'new-pw-12345', 'new-pw-12345')
    fireEvent.click(pwButton())
    await waitFor(() => expect(pwButton().getAttribute('aria-busy') === 'true').toBe(true))
    fireEvent.click(screen.getByRole('tab', { name: 'Planning' }))
    expect(saveButton().getAttribute('aria-busy') === 'true').toBe(false)
    await act(async () => {
      change.resolve(undefined)
    })
    fireEvent.click(screen.getByRole('tab', { name: 'Account' }))
    await waitFor(() => expect(pwButton().getAttribute('aria-busy') === 'true').toBe(false))
  })
})

describe('SettingsPage — xlsx import', () => {
  it('offers no import card at all when the settings load failed', async () => {
    vi.mocked(fetchAppSettings).mockRejectedValue(new ApiError('settings unavailable', 503))
    renderPage('data')

    expect(await screen.findByText(/Couldn't load settings/)).toBeTruthy()
    // The card shares the two forms' `loadedOnce` gate on purpose: a settings GET that
    // failed means the API is unreachable, and an upload card that could only fail —
    // possibly after the user picked a 14 MB workbook — is not worth offering.
    expect(screen.queryByLabelText('Workbook (.xlsx)')).toBeNull()
    expect(screen.queryByRole('button', { name: /^dry run/i })).toBeNull()
  })

  it('notes that an apply resets the taxes inputs, and only Single’s brackets and deductions & credits', async () => {
    renderPage('data')
    await screen.findByLabelText('Workbook (.xlsx)')
    // The same words as the clobber warning: the importer never writes a married table.
    expect(
      screen.getByText(
        /taxes inputs, and the Single brackets and deductions & credits, edited here for sheet-covered years are reset to the sheet\./,
      ),
    ).toBeTruthy()
    // ...and the card's ⓘ, once opened, says the same.
    fireEvent.click(within(importCard()).getByRole('button', { name: /^About Dry run/ }))
    expect(screen.getByRole('tooltip').textContent).toContain(
      'taxes inputs, and the Single brackets and deductions & credits, of sheet-covered years reset to the sheet.',
    )
  })

  it('arms Dry run with a chosen file, and Apply only with a clean dry-run report', async () => {
    vi.mocked(importXlsx).mockResolvedValue(makeReport(SPENDING_DIFF))
    renderPage('data')
    await screen.findByLabelText('Workbook (.xlsx)')

    expect((dryButton().getAttribute('aria-disabled') === 'true')).toBe(true)
    expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(true)

    pick(xlsx())
    expect((dryButton().getAttribute('aria-disabled') === 'true')).toBe(false)
    // A file is not a permission: Apply waits on a REPORT, so nothing reaches the live
    // database that has not been parsed and shown to the user first.
    expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(true)

    fireEvent.click(dryButton())
    await waitFor(() => expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(false))
  })

  it('dry-runs the chosen file and renders the per-sheet diff', async () => {
    vi.mocked(importXlsx).mockResolvedValue(makeReport(SPENDING_DIFF))
    renderPage('data')
    await screen.findByLabelText('Workbook (.xlsx)')

    const file = xlsx()
    pick(file)
    fireEvent.click(dryButton())

    await waitFor(() => expect(vi.mocked(importXlsx)).toHaveBeenCalledTimes(1))
    // The File object itself, dry-run flag ON. The server keeps nothing between the two
    // calls, so the same File is what Apply will upload again.
    expect(vi.mocked(importXlsx).mock.calls[0]).toEqual([file, true])

    expect(await screen.findByText('Dry run — nothing was written.')).toBeTruthy()
    // By role: the Appearance card's Landing page select carries a 'Spending' option too.
    expect(screen.getByRole('heading', { name: 'Spending' })).toBeTruthy()
    expect(screen.getByText('transaction')).toBeTruthy()
    // A header row, unlike the plan's headerless skeleton: the glyphs alone say nothing
    // about which of the importer's four verbs a number belongs to.
    expect(screen.getByRole('columnheader', { name: 'Entity' })).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: 'Created' })).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: 'Updated' })).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: 'Unchanged' })).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: 'Deleted' })).toBeTruthy()
    // creates / updates / skips / deletes, each in its own cell.
    expect(screen.getByText('+2')).toBeTruthy()
    expect(screen.getByText('~1')).toBeTruthy()
    expect(screen.getByText('=3')).toBeTruthy()
    expect(screen.getByText('−0')).toBeTruthy()
    expect(screen.getByText('WARN: row 12: unmapped category "Misc"')).toBeTruthy()
    // The server sends a capped sample list plus how many it dropped; the summary has to
    // say both, or a 2-line preview would read as the whole change.
    expect(screen.getByText('2 sample changes (+7 more)')).toBeTruthy()
    expect(screen.getByText('2024-03-05 new: Gas 51.00')).toBeTruthy()
    // All nine sheets come back on every report; the eight that changed nothing are not
    // headings — a wall of empty sections would bury the one that did.
    expect(screen.queryByRole('heading', { name: 'Paycheck' })).toBeNull()
    expect(screen.queryByText(APPLIED_NOTE)).toBeNull()
  })

  it('lists a sheet whose only content is samples', async () => {
    vi.mocked(importXlsx).mockResolvedValue(
      makeReport({ paycheck: { samples: ['2024-06-14 gross 12500.00 -> 12750.00'] } }),
    )
    renderPage('data')
    await screen.findByLabelText('Workbook (.xlsx)')

    pick(xlsx())
    fireEvent.click(dryButton())

    // The fourth arm of the has-content filter: a sheet can change nothing countable and
    // still have something to show. Dropped, its preview lines would vanish silently.
    expect(await screen.findByRole('heading', { name: 'Paycheck' })).toBeTruthy()
    // No "(+n more)" when nothing was dropped — the cap is news only when it bit.
    expect(screen.getByText('1 sample changes')).toBeTruthy()
    expect(screen.getByText('2024-06-14 gross 12500.00 -> 12750.00')).toBeTruthy()
    // Samples are not a refusal: a clean sheet with a preview still arms Apply.
    await waitFor(() => expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(false))
  })

  it('renders sheet errors and leaves Apply disabled', async () => {
    vi.mocked(importXlsx).mockResolvedValue(
      makeReport({ taxes: { errors: ['2024: bracket rows overlap at 100000'] } }),
    )
    renderPage('data')
    await screen.findByLabelText('Workbook (.xlsx)')

    pick(xlsx())
    fireEvent.click(dryButton())

    expect(await screen.findByText('ERROR: 2024: bracket rows overlap at 100000')).toBeTruthy()
    // A dry run that found errors is a REFUSAL, not a preview: the same workbook applied
    // would write every sheet that parsed and leave this one half-imported.
    expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(true)
  })

  it('renders a sheet key the view does not know about', async () => {
    vi.mocked(importXlsx).mockResolvedValue(
      makeReport({ crypto: { errors: ['row 3: unknown symbol "XBT"'] } }),
    )
    renderPage('data')
    await screen.findByLabelText('Workbook (.xlsx)')

    pick(xlsx())
    fireEvent.click(dryButton())

    // A tenth backend sheet must not be able to fail INVISIBLY. The card's own error scan
    // walks every key of report.sheets — so a key the view's fixed order has not caught up
    // with would disable Apply with nothing on screen to explain it.
    expect(await screen.findByText('ERROR: row 3: unknown symbol "XBT"')).toBeTruthy()
    // Labelled by its raw key: a guess would be worse than the server's own word.
    expect(screen.getByText('crypto')).toBeTruthy()
    expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(true)
  })

  it('drops the report when another file is picked', async () => {
    vi.mocked(importXlsx).mockResolvedValue(makeReport(SPENDING_DIFF))
    renderPage('data')
    await screen.findByLabelText('Workbook (.xlsx)')

    pick(xlsx())
    fireEvent.click(dryButton())
    expect(await screen.findByText('Dry run — nothing was written.')).toBeTruthy()

    pick(xlsx('last-week.xlsx'))
    // The report described exactly one workbook. Left on screen it would be a diff of the
    // OLD file arming Apply for the new one.
    expect(screen.queryByText('Dry run — nothing was written.')).toBeNull()
    expect(screen.queryByText('+2')).toBeNull()
    expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(true)
  })

  it('spends no request when the clobber warning is declined', async () => {
    vi.mocked(importXlsx).mockResolvedValue(makeReport(SPENDING_DIFF))
    renderPage('data')
    await screen.findByLabelText('Workbook (.xlsx)')

    pick(xlsx())
    fireEvent.click(dryButton())
    await waitFor(() => expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(false))
    fireEvent.click(applyButton())
    expect((await screen.findByRole('alertdialog')).textContent).toContain(CLOBBER_WARNING.split('? ')[1])
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('alertdialog')).toBeNull()
    // One call: the dry run. "No" means nothing was uploaded a second time.
    expect(vi.mocked(importXlsx)).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Applied.')).toBeNull()
  })

  it('applies the same file once the clobber warning is accepted', async () => {
    vi.mocked(importXlsx)
      .mockResolvedValueOnce(makeReport(SPENDING_DIFF))
      .mockResolvedValueOnce(makeReport(SPENDING_DIFF, true))
    renderPage('data')
    await screen.findByLabelText('Workbook (.xlsx)')

    const file = xlsx()
    pick(file)
    fireEvent.click(dryButton())
    await waitFor(() => expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(false))
    fireEvent.click(applyButton())
    expect((await screen.findByRole('alertdialog')).textContent).toContain(CLOBBER_WARNING.split('? ')[1])
    fireEvent.click(screen.getByRole('button', { name: 'Apply workbook' }))

    // The sentence names the one thing a dry run cannot show: sheet-covered years win, so
    // taxes work done in the UI for those years is gone after this.
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await waitFor(() => expect(vi.mocked(importXlsx)).toHaveBeenCalledTimes(2))
    expect(vi.mocked(importXlsx).mock.calls[1]).toEqual([file, false])

    expect(await screen.findByText('Applied.')).toBeTruthy()
    expect(screen.getByText(APPLIED_NOTE)).toBeTruthy()
    expect(screen.queryByText('Dry run — nothing was written.')).toBeNull()
    // An applied report arms nothing: applying the same workbook twice means dry-running
    // it again, which is also the only way to see what the second pass would do.
    expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(true)
  })

  it('toasts the restore point an applied import saved, and Roll back… pre-selects it in Restore', async () => {
    const point = 'pre-restore-20260904-161500-123456.zip'
    vi.mocked(importXlsx)
      .mockResolvedValueOnce(makeReport(SPENDING_DIFF))
      .mockResolvedValueOnce({ ...makeReport(SPENDING_DIFF, true), restore_point: point })
    render(
      <MemoryRouter initialEntries={['/settings?section=data']}>
        <ToastProvider>
          <ConfirmProvider><SettingsPage /></ConfirmProvider>
        </ToastProvider>
      </MemoryRouter>,
    )
    await screen.findByLabelText('Workbook (.xlsx)')
    pick(xlsx())
    fireEvent.click(dryButton())
    await waitFor(() => expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(false))
    // From the moment the apply returns, the point is on the volume: every later read lists it.
    vi.mocked(fetchRestorePoints).mockResolvedValue([
      {
        name: point,
        at: '2026-09-04T16:15:00.123456+00:00',
        size_bytes: 1024,
        alembic_head: null,
        restorable: true,
        kind: 'restore_point',
      },
    ])
    fireEvent.click(applyButton())
    expect((await screen.findByRole('alertdialog')).textContent).toContain(CLOBBER_WARNING.split('? ')[1])
    fireEvent.click(screen.getByRole('button', { name: 'Apply workbook' }))
    expect(
      await screen.findByText(/^Workbook imported\. The data it replaced is saved as a restore point \(/),
    ).toBeTruthy()
    // The applied report names the file too, in the Restore report's own words.
    expect(screen.getByText(`Restore point written: ${point}`)).toBeTruthy()
    // The Backups card lists the new point without a reload: the page told both cards the
    // volume changed when the apply settled.
    const backups = document.getElementById('backups') as HTMLElement
    expect(await within(backups).findByText(point)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Roll back…' }))
    await waitFor(() =>
      expect((screen.getByLabelText('Stored snapshot') as HTMLSelectElement).value).toBe(point),
    )
    // Selected, never restored: nothing but the import itself was uploaded.
    expect(vi.mocked(importXlsx)).toHaveBeenCalledTimes(2)
  })

  it('renders a refused upload verbatim in the card error slot', async () => {
    vi.mocked(importXlsx).mockRejectedValue(new ApiError('File too large (max 15 MB)', 413))
    renderPage('data')
    await screen.findByLabelText('Workbook (.xlsx)')

    pick(xlsx())
    fireEvent.click(dryButton())

    // The router's own sentence: it names the limit, which no client-side paraphrase does.
    expect(await screen.findByText('File too large (max 15 MB)')).toBeTruthy()
    expect(screen.queryByText('Dry run — nothing was written.')).toBeNull()
    // Under every failure: a File is a lazy handle on a disk offset, so re-saving the
    // workbook from Excel invalidates it and the read fails at upload time looking like a
    // network problem. The one cause a message from the server can never name.
    expect(screen.getByText(STALE_FILE_HINT)).toBeTruthy()

    // Anything that is not an ApiError never reached the router, so there is no detail to
    // quote — the card says the one useful thing instead.
    vi.mocked(importXlsx).mockRejectedValue(new TypeError('Failed to fetch'))
    fireEvent.click(dryButton())
    expect(await screen.findByText('Import failed — is the server reachable?')).toBeTruthy()
    expect(screen.queryByText('File too large (max 15 MB)')).toBeNull()
  })

  it('disarms Apply when the apply itself fails — the standing diff is now a guess', async () => {
    vi.mocked(importXlsx)
      .mockResolvedValueOnce(makeReport(SPENDING_DIFF))
      .mockRejectedValueOnce(new ApiError('import failed: database is locked', 500))
    renderPage('data')
    await screen.findByLabelText('Workbook (.xlsx)')

    pick(xlsx())
    fireEvent.click(dryButton())
    await waitFor(() => expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(false))
    fireEvent.click(applyButton())
    expect((await screen.findByRole('alertdialog')).textContent).toContain(CLOBBER_WARNING.split('? ')[1])
    fireEvent.click(screen.getByRole('button', { name: 'Apply workbook' }))

    expect(await screen.findByText('import failed: database is locked')).toBeTruthy()
    // A failed APPLY may still have written — the import is not one transaction. The
    // dry-run diff on screen describes the database as it was BEFORE that half-write, so
    // it is no longer a true preview and must not be left arming Apply for a second pass.
    await waitFor(() => expect(screen.queryByText('Dry run — nothing was written.')).toBeNull())
    expect(screen.queryByText('+2')).toBeNull()
    expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(true)
    // Recovery is still one click: the file is still chosen, so a fresh dry run says where
    // things actually stand.
    expect((dryButton().getAttribute('aria-disabled') === 'true')).toBe(false)
    expect(fileBox().disabled).toBe(false)
  })

  it('keeps the standing diff when a DRY RUN fails — that pass wrote nothing', async () => {
    vi.mocked(importXlsx)
      .mockResolvedValueOnce(makeReport(SPENDING_DIFF))
      .mockRejectedValueOnce(new ApiError('import failed: sheet "Spending" is missing', 400))
    renderPage('data')
    await screen.findByLabelText('Workbook (.xlsx)')

    pick(xlsx())
    fireEvent.click(dryButton())
    expect(await screen.findByText('Dry run — nothing was written.')).toBeTruthy()

    fireEvent.click(dryButton())
    expect(await screen.findByText('import failed: sheet "Spending" is missing')).toBeTruthy()

    // The mirror of the failed APPLY above, and the reason that clear is conditional: a dry
    // run writes NOTHING, so the diff already on screen still describes the same database
    // and is still a true preview. Dropping it here would throw away a good answer over a
    // request that changed nothing — and leave Apply disarmed for no reason.
    expect(screen.getByText('Dry run — nothing was written.')).toBeTruthy()
    expect(screen.getByText('+2')).toBeTruthy()
    expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(false)
    // Every failure carries it, the recoverable ones included.
    expect(screen.getByText(STALE_FILE_HINT)).toBeTruthy()
  })

  it('shuts every import door while a request is in flight', async () => {
    const run = deferred<ImportReport>()
    vi.mocked(importXlsx).mockReturnValue(run.promise)
    renderPage('data')
    await screen.findByLabelText('Workbook (.xlsx)')

    pick(xlsx())
    fireEvent.click(dryButton())

    await waitFor(() => expect((dryButton().getAttribute('aria-disabled') === 'true')).toBe(true))
    // Both buttons AND the file input: with all three shut there is no way to start a
    // second upload behind the first, which is what buys this card its missing seq guard.
    expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(true)
    expect(fileBox().disabled).toBe(true)
    // Separate tasks keep their own request states; switching does not cancel the import.
    fireEvent.click(screen.getByRole('tab', { name: 'Planning' }))
    await screen.findByLabelText('Withdrawal rate (% / year)')
    expect(saveButton().disabled).toBe(false)
    fireEvent.click(screen.getByRole('tab', { name: 'Account' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Change password' }))
    await screen.findByLabelText('Current password')
    expect(pwButton().disabled).toBe(false)

    await act(async () => {
      run.resolve(makeReport(SPENDING_DIFF))
    })
    fireEvent.click(screen.getByRole('tab', { name: 'Data' }))
    await waitFor(() => expect((dryButton().getAttribute('aria-disabled') === 'true')).toBe(false))
    expect(fileBox().disabled).toBe(false)
    expect((applyButton().getAttribute('aria-disabled') === 'true')).toBe(false)
  })
})

describe('SettingsPage — system card', () => {
  it('mounts the System card alongside the forms', async () => {
    renderPage('data')
    // A row the card still OWNS: the four scheduler facts moved to the Price refresh card
    // (2026-09-06 spec §3.3), which renders on this same page.
    expect(await screen.findByText('No backup recorded')).toBeDefined()
  })
})

describe('SettingsPage — backups and restore cards', () => {
  it('offers neither card when the settings load failed', async () => {
    vi.mocked(fetchAppSettings).mockRejectedValue(new ApiError('settings unavailable', 503))
    renderPage('data')
    expect(await screen.findByText(/Couldn't load settings/)).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Restore' })).toBeNull()
    expect(vi.mocked(fetchSnapshots)).not.toHaveBeenCalled()
  })

  // The plan's Phase 2 smoke, as a test: the two cards hold SEPARATE copies of the stored
  // list, so a file written by Snapshot now exists only in the Backups card's — and the
  // Restore… link it offers names a snapshot the Restore card has never heard of.
  it('carries a Snapshot now file to the Restore card through the Restore… link', async () => {
    const fresh: SnapshotEntry = {
      name: 'finance-export-20260904-091500.zip',
      at: '2026-09-04T09:15:00+00:00',
      size_bytes: 2_097_152,
      alembic_head: 'c3a7e19d5b42',
      restorable: true,
    }
    vi.mocked(createSnapshot).mockResolvedValue(fresh)
    renderPage('data')
    await screen.findByText(/No stored snapshots yet/)
    fireEvent.click(screen.getByRole('button', { name: 'Snapshot now' }))
    const link = await screen.findByRole('link', { name: 'Restore…' })
    // Only the server knows about the new file; the Restore card must go and look.
    vi.mocked(fetchSnapshots).mockResolvedValue([fresh])
    fireEvent.click(link)
    await waitFor(() =>
      expect((screen.getByLabelText('Stored snapshot') as HTMLSelectElement).value).toBe(
        fresh.name,
      ),
    )
    expect(vi.mocked(fetchSnapshots)).toHaveBeenCalledTimes(3) // two mounts, then the look
  })
})

describe('SettingsPage — appearance card', () => {
  it('keeps the Appearance card when the settings load failed', async () => {
    vi.mocked(fetchAppSettings).mockRejectedValue(new ApiError('settings unavailable', 503))
    renderPage('account')

    expect(await screen.findByText(/Couldn't load settings/)).toBeTruthy()
    // It owns no fetch, so it sits OUTSIDE the loadedOnce gate the other cards share: theme
    // and density — and the palette's #appearance jump — still work when the API is
    // unreachable, which is one of the moments a reader most wants the light theme back.
    expect(screen.getByRole('region', { name: 'Appearance' })).toBeTruthy()
    expect(document.getElementById('appearance')).not.toBeNull()
    // The cards that DO need the API are still gone.
    expect(screen.queryByLabelText('Workbook (.xlsx)')).toBeNull()
  })
})

describe('SettingsPage — household, accounts and categories cards', () => {
  it('mounts the three management cards and feeds the roster its people', async () => {
    renderPage()

    // By id, never by name: the rail chip, the section band and the card heading all read
    // "Household" now (2026-09-06 spec §3.1–§3.2), so a text query finds three elements —
    // and, worse, resolves against the chip before the cards are even mounted.
    await waitFor(() => expect(document.getElementById('household')).not.toBeNull())
    expect(document.getElementById('accounts')).not.toBeNull()
    expect(document.getElementById('categories')).not.toBeNull()

    // The people list is LIFTED out of the Household card so the Accounts owner select is
    // never a render behind it: a partner added above is selectable below without a reload.
    // (Both management tables carry a "Sort order" box, so page-level queries must never
    // reach for that label — the Owner select is unique.)
    await waitFor(() =>
      expect(
        [...(screen.getByLabelText('Owner') as HTMLSelectElement).options].map(
          (o) => o.textContent,
        ),
      ).toEqual(['Joint', 'Me']),
    )
  })

  it('offers none of the three cards when the settings load failed', async () => {
    vi.mocked(fetchAppSettings).mockRejectedValue(new ApiError('settings unavailable', 503))
    renderPage()

    expect(await screen.findByText(/Couldn't load settings/)).toBeTruthy()
    // They share the import card's `loadedOnce` gate: a settings GET that failed means the
    // API is unreachable, and three cards that could only fail are not worth offering. By id:
    // the rail chip that says "Household" rides the scope row whatever the API answered.
    expect(document.getElementById('household')).toBeNull()
    expect(document.getElementById('accounts')).toBeNull()
    expect(document.getElementById('categories')).toBeNull()
    expect(vi.mocked(fetchHousehold)).not.toHaveBeenCalled()
  })
})

describe('SettingsPage — assistant card', () => {
  it('opens Assistant in Integrations, behind the same loadedOnce gate', async () => {
    renderPage('integrations')

    fireEvent.click(await screen.findByRole('link', { name: /^Assistant/ }))
    const assistant = await screen.findByRole('region', { name: 'Assistant' })
    expect(assistant.closest('[role="tabpanel"]')?.getAttribute('hidden')).toBeNull()
    expect(screen.queryByRole('heading', { name: /Contribution limits/ })).toBeNull()
    await waitFor(() => expect(vi.mocked(fetchAssistantSettings)).toHaveBeenCalledTimes(1))
  })

  it('shows one service, remembers unsaved edits and keeps all status links after collapsing details', async () => {
    renderPage('integrations')
    const summary = within(await screen.findByRole('group', { name: 'Integration status' }))
    expect(await screen.findByRole('region', { name: 'Account connections' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Price refresh' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Assistant' })).toBeNull()
    const calendar = await summary.findByRole('link', { name: /^Calendar feed/ })
    fireEvent.click(calendar)
    const panel = await screen.findByRole('region', { name: 'Calendar feed' })
    const field = await within(panel).findByLabelText('Label for the new link')
    fireEvent.change(field, { target: { value: 'Tablet' } })
    fireEvent.click(summary.getByRole('link', { name: /^Assistant/ }))
    expect(screen.queryByRole('region', { name: 'Calendar feed' })).toBeNull()
    expect(screen.getByRole('region', { name: 'Assistant' })).toBeTruthy()
    fireEvent.click(screen.getByRole('link', { name: /Hide details/ }))
    expect(screen.queryByRole('region', { name: 'Assistant' })).toBeNull()
    expect(summary.getAllByRole('link')).toHaveLength(4)
    fireEvent.click(calendar)
    expect(calendar.getAttribute('aria-current')).toBe('location')
    expect(screen.getByDisplayValue('Tablet')).toBe(field)
    expect(vi.mocked(fetchAssistantSettings)).toHaveBeenCalledTimes(1)
  })

  it('offers no Assistant card when the settings load failed', async () => {
    vi.mocked(fetchAppSettings).mockRejectedValue(new ApiError('settings unavailable', 503))
    renderPage('integrations')

    expect(await screen.findByText(/Couldn't load settings/)).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Assistant' })).toBeNull()
    expect(vi.mocked(fetchAssistantSettings)).not.toHaveBeenCalled()
  })
})

describe('SettingsPage — back from SnapTrade (2026-12-17 account connections spec §11.3)', () => {
  it('takes the flag once, shows Integrations › Account connections and reconciles once', async () => {
    sessionStorage.setItem('connections:returning', JSON.stringify({ kind: 'add', at: Date.now() }))
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <ConfirmProvider><SettingsPage /></ConfirmProvider>
      </MemoryRouter>,
    )
    const card = await screen.findByRole('region', { name: 'Account connections' })
    expect(card.closest('[role="tabpanel"]')?.getAttribute('hidden')).toBeNull()
    expect(screen.getByRole('tab', { name: 'Integrations' }).getAttribute('aria-selected')).toBe('true')
    expect(sessionStorage.getItem('connections:returning')).toBeNull()
    await waitFor(() => expect(vi.mocked(reconcileSnaptrade)).toHaveBeenCalledTimes(1))
  })

  it('asks nothing of SnapTrade on an ordinary visit', async () => {
    renderPage('integrations')
    await screen.findByRole('region', { name: 'Account connections' })
    await waitFor(() => expect(vi.mocked(fetchConnections)).toHaveBeenCalled())
    expect(vi.mocked(reconcileSnaptrade)).not.toHaveBeenCalled()
  })
})

describe('SettingsPage — Account connections follows the roster (2026-12-17 spec §11)', () => {
  it('re-reads the connections card after a household member is added on another tab', async () => {
    vi.mocked(createPerson).mockResolvedValue({ id: 9, name: 'Partner', is_primary: false })
    renderPage('integrations')
    await screen.findByRole('region', { name: 'Account connections' })
    await waitFor(() => expect(vi.mocked(fetchConnections)).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('tab', { name: 'Household' }))
    fireEvent.click(await screen.findByRole('button', { name: /^\+ New member/ }))
    fireEvent.change(screen.getByLabelText('Add a household member'), { target: { value: 'Partner' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add member' }))
    await waitFor(() => expect(vi.mocked(createPerson)).toHaveBeenCalledWith('Partner'))
    await waitFor(() => expect(vi.mocked(fetchConnections)).toHaveBeenCalledTimes(2))
  })
})

describe('SettingsPage — health and activity cards', () => {
  it('offers neither card when the settings load failed', async () => {
    vi.mocked(fetchAppSettings).mockRejectedValue(new ApiError('settings unavailable', 503))
    renderPage('data')
    expect(await screen.findByText(/Couldn't load settings/)).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Data health' })).toBeNull()
    expect(vi.mocked(fetchHealth)).not.toHaveBeenCalled()
  })
})

describe('SettingsPage — task views', () => {
  const el = (id: string) => document.getElementById(id) as HTMLElement

  it('makes every settings task reachable while showing one panel at a time', async () => {
    renderPage()
    await waitFor(() => expect(document.getElementById('accounts')).not.toBeNull())
    const tasks = [
      ['Household', 'sec-household', 'household', 'categories', 'accounts'],
      ['Planning', 'sec-planning', 'limits', 'plan-assumptions'],
      ['Account', 'sec-account', 'appearance', 'password'],
      ['Integrations', 'sec-integrations', 'connections', 'price-refresh', 'assistant', 'calendar'],
      ['Data', 'sec-data', 'health', 'activity', 'backups', 'system', 'import', 'restore'],
    ]
    for (const [label, heading, ...cards] of tasks) {
      fireEvent.click(screen.getByRole('tab', { name: label }))
      const panel = screen.getByRole('tabpanel', { name: label })
      await waitFor(() => expect(cards.every((id) => panel.contains(el(id)))).toBe(true))
      expect(screen.getAllByRole('tabpanel')).toHaveLength(1)
      expectInDocumentOrder(el(heading), ...cards.map(el))
      expect(el(heading).tagName).toBe('H2')
      expect(el(heading).classList.contains('card')).toBe(false)
      // The band duplicates the selected tab's label (2026-09-13 spec §3, audit S-1): hidden from
      // sight, kept for assistive tech and as the legacy #sec-* anchor.
      expect(el(heading).classList.contains('visually-hidden')).toBe(true)
    }
  })

  it('preserves an unfinished planning edit across task changes', async () => {
    renderPage('planning')
    const rate = await screen.findByLabelText('Withdrawal rate (% / year)')
    fireEvent.change(rate, { target: { value: '3.75' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Data' }))
    expect(screen.queryByRole('region', { name: 'Plan assumptions' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Planning' }))
    expect((screen.getByLabelText('Withdrawal rate (% / year)') as HTMLInputElement).value).toBe('3.75')
    expect(putAppSettings).not.toHaveBeenCalled()
  })

  it('mounts accessible task navigation in the sticky scope row', async () => {
    renderPage()
    await waitFor(() => expect(document.getElementById('accounts')).not.toBeNull())
    const row = document.querySelector('.page-frame-scope') as HTMLElement
    expect(row).not.toBeNull()
    expect(within(row).getByRole('tablist', { name: 'Settings views' })).toBeTruthy()
    const jumps = within(screen.getByRole('navigation', { name: 'Jump to settings' }))
    expect(jumps.getByRole('link', { name: 'Spending categories' }).getAttribute('href')).toBe('/settings?section=household#categories')
    for (const link of jumps.getAllByRole('link')) {
      expect(document.getElementById((link as HTMLAnchorElement).hash.slice(1))).toBeTruthy()
    }
  })

  it('keeps the Account band and Appearance outside the loadedOnce gates', async () => {
    vi.mocked(fetchAppSettings).mockRejectedValue(new ApiError('settings unavailable', 503))
    renderPage('account')

    expect(await screen.findByText(/Couldn't load settings/)).toBeTruthy()
    // Appearance owns no fetch, so theme, density and the palette's #appearance jump keep
    // working when the API is unreachable — and its band comes with it.
    expect(document.getElementById('appearance')).not.toBeNull()
    expect(document.getElementById('sec-account')).not.toBeNull()
    // The other four bands are gated with their cards: a heading over cards that are not
    // coming would promise what the API cannot give.
    expect(document.getElementById('sec-data')).toBeNull()
    expect(document.getElementById('sec-household')).toBeNull()
    expect(screen.getByRole('tab', { name: 'Account' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Household' }).getAttribute('aria-selected')).toBe(
      'false',
    )
  })
})

describe('SettingsPage — anchored arrival from the palette', () => {
  it('scrolls the addressed card into view and rings it for a moment', async () => {
    // jsdom implements no scrollIntoView (HoldingDetailPanel carries the same note), so
    // this stub is both why the call is safe and how the scroll is observed.
    const scrollIntoView = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      value: scrollIntoView,
      configurable: true,
      writable: true,
    })
    try {
      render(
        <MemoryRouter initialEntries={['/settings#limits']}>
          <ConfirmProvider><SettingsPage /></ConfirmProvider>
        </MemoryRouter>,
      )
      // waitFor from the first tick rather than findBy-then-assert: the ring lives for
      // 1.2 s of WALL clock, and a slow load would otherwise let it expire unobserved.
      // The cards exist only once the first load resolves — the effect waits for that,
      // which is the whole reason the browser's own hash handling cannot do this job.
      await waitFor(() =>
        expect(
          document.getElementById('limits')?.classList.contains('is-highlighted'),
        ).toBe(true),
      )
      expect(scrollIntoView).toHaveBeenCalled()

      // …and the ring is a moment, not a permanent state.
      await waitFor(
        () =>
          expect(
            document.getElementById('limits')?.classList.contains('is-highlighted'),
          ).toBe(false),
        { timeout: 2500 },
      )
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    }
  })

  it('scrolls to a section band without ringing it', async () => {
    const scrollIntoView = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      value: scrollIntoView,
      configurable: true,
      writable: true,
    })
    try {
      render(
        <MemoryRouter initialEntries={['/settings#sec-planning']}>
          <ConfirmProvider><SettingsPage /></ConfirmProvider>
        </MemoryRouter>,
      )
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalled())
      // A band is not a card: an outline round a bare heading rings nothing the reader asked
      // for (spec §3.2). Card hashes keep today's ring — the tests above still pin that.
      expect(document.getElementById('sec-planning')?.classList.contains('is-highlighted')).toBe(
        false,
      )
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    }
  })

  it('takes the page back to the card while the cards above it are still growing', async () => {
    const scrollIntoView = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      value: scrollIntoView,
      configurable: true,
      writable: true,
    })
    try {
      render(
        <MemoryRouter initialEntries={['/settings#calendar']}>
          <ConfirmProvider><SettingsPage /></ConfirmProvider>
        </MemoryRouter>,
      )
      await waitFor(() =>
        expect(document.getElementById('calendar')?.classList.contains('is-highlighted')).toBe(
          true,
        ),
      )
      const landed = scrollIntoView.mock.calls.length
      // THREE observers now: PageFrame measures the sticky block into --sticky-inset with one
      // of its own (2026-09-06 spec §3.2 put the strip in that block), and LocalSectionNav keeps
      // its sliding indicator under the selected tab with another (2026-09-13 polish §2.4). The
      // chase is picked by WHAT it watches — the whole body — because construction order is an
      // accident of which effect runs first, and this test is about the page's arrival.
      expect(resizeObservers.filter((observer) => observer.targets.includes(document.body))).toHaveLength(1)
      const chase = bodyObserver()
      expect(chase).toBeDefined()
      if (chase === undefined) throw new Error('the arrival chase never observed the body')

      // Every card here fetches its own data and grows as it lands, so the addressed card
      // slides DOWN after the jump: measured in the browser smoke, #calendar went from 585px
      // to 1898px — a full viewport below the fold — 400 ms after arriving, leaving the
      // arrival looking at whatever card ended up there instead.
      act(() => chase.fire())
      expect(scrollIntoView.mock.calls.length).toBeGreaterThan(landed)

      // It lets go with the ring: a layout shift minutes later must never yank the page back.
      await waitFor(
        () =>
          expect(document.getElementById('calendar')?.classList.contains('is-highlighted')).toBe(
            false,
          ),
        { timeout: 2500 },
      )
      expect(chase.disconnected).toBe(true)
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    }
  })

  it('still lands and rings where there is no ResizeObserver at all', async () => {
    // The stub above is this file's convenience, not a fact about every runtime: an older
    // browser (or a jsdom test in some other file that renders this page under a hash) has
    // no ResizeObserver, and an unguarded `new` would turn the arrival into a crash. The
    // chase is the optional part; landing on the card and ringing it is not.
    vi.stubGlobal('ResizeObserver', undefined)
    const scrollIntoView = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      value: scrollIntoView,
      configurable: true,
      writable: true,
    })
    try {
      render(
        <MemoryRouter initialEntries={['/settings#calendar']}>
          <ConfirmProvider><SettingsPage /></ConfirmProvider>
        </MemoryRouter>,
      )
      await waitFor(() =>
        expect(document.getElementById('calendar')?.classList.contains('is-highlighted')).toBe(
          true,
        ),
      )
      expect(scrollIntoView).toHaveBeenCalled()
      expect(resizeObservers).toHaveLength(0)
      // And it still lets go — the timer, not the observer, is what un-rings the card.
      await waitFor(
        () =>
          expect(document.getElementById('calendar')?.classList.contains('is-highlighted')).toBe(
            false,
          ),
        { timeout: 2500 },
      )
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    }
  })

  it('keeps the ring on the card a Restore… link aimed at, after the arrival is consumed', async () => {
    const fresh: SnapshotEntry = {
      name: 'finance-export-20260904-091500.zip',
      at: '2026-09-04T09:15:00+00:00',
      size_bytes: 2_097_152,
      alembic_head: 'c3a7e19d5b42',
      restorable: true,
    }
    const snapshots = deferred<SnapshotEntry[]>()
    vi.mocked(fetchSnapshots).mockReturnValue(snapshots.promise)
    render(
      <MemoryRouter
        initialEntries={[`/settings?restore=${encodeURIComponent(fresh.name)}#restore`]}
      >
        <ConfirmProvider><SettingsPage /></ConfirmProvider>
      </MemoryRouter>,
    )
    // The ring lands as soon as the cards exist; the arrival is still waiting for the list.
    await waitFor(() =>
      expect(document.getElementById('restore')?.classList.contains('is-highlighted')).toBe(true),
    )
    await act(async () => {
      snapshots.resolve([fresh])
    })
    expect((screen.getByLabelText('Stored snapshot') as HTMLSelectElement).value).toBe(fresh.name)
    // Consuming ?restore= must not take the anchor with it: this effect is keyed on the
    // hash, and a hash-less re-render would cancel the only timer that unrings the card.
    expect(document.getElementById('restore')?.classList.contains('is-highlighted')).toBe(true)
    await waitFor(
      () =>
        expect(document.getElementById('restore')?.classList.contains('is-highlighted')).toBe(
          false,
        ),
      { timeout: 2500 },
    )
  })

  it('takes the ring off the card it leaves when the anchor moves', async () => {
    render(
      <MemoryRouter initialEntries={['/settings#limits']}>
        <ConfirmProvider><SettingsPage /></ConfirmProvider>
        <AnchorProbe to="/settings#backups" />
      </MemoryRouter>,
    )
    await waitFor(() =>
      expect(document.getElementById('limits')?.classList.contains('is-highlighted')).toBe(true),
    )
    fireEvent.click(screen.getByRole('button', { name: 'go' }))
    // The ring belongs to the anchor, not to the page. Clearing the timer is only half of
    // taking it back — the class has to come off with it, or the card keeps it for good.
    expect(document.getElementById('limits')?.classList.contains('is-highlighted')).toBe(false)
    expect(document.getElementById('backups')?.classList.contains('is-highlighted')).toBe(true)
  })

  it('leaves every card unrung when the URL carries no anchor', async () => {
    renderPage('planning')
    const limits = await screen.findByRole('region', { name: 'Contribution limits' })
    expect(limits.classList.contains('is-highlighted')).toBe(false)
  })
})

// An in-page navigate, the shape every anchored arrival takes once the page is mounted:
// the palette and the Backups card's Restore… link both push a new hash onto a page
// that is already there.
function AnchorProbe({ to }: { to: string }) {
  const navigate = useNavigate()
  return (
    <button type="button" onClick={() => navigate(to)}>
      go
    </button>
  )
}

describe('SettingsPage — calendar feed card', () => {
  it('mounts the Calendar feed card with its anchor', async () => {
    renderPage('integrations')
    fireEvent.click(await screen.findByRole('link', { name: /^Calendar feed/ }))
    expect(await screen.findByRole('region', { name: 'Calendar feed' })).toBeTruthy()
    // The palette's /settings#calendar destination is this id (paletteRegistry).
    expect(document.getElementById('calendar')).not.toBeNull()
  })
})

describe('SettingsPage — anchored arrival from the palette', () => {
  it('scrolls the addressed card into view and rings it for a moment', async () => {
    // jsdom implements no scrollIntoView (HoldingDetailPanel carries the same note), so
    // this stub is both why the call is safe and how the scroll is observed.
    const scrollIntoView = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      value: scrollIntoView,
      configurable: true,
      writable: true,
    })
    try {
      render(
        <MemoryRouter initialEntries={['/settings#limits']}>
          <ConfirmProvider><SettingsPage /></ConfirmProvider>
        </MemoryRouter>,
      )
      // waitFor from the first tick rather than findBy-then-assert: the ring lives for
      // 1.2 s of WALL clock, and a slow load would otherwise let it expire unobserved.
      // The cards exist only once the first load resolves — the effect waits for that,
      // which is the whole reason the browser's own hash handling cannot do this job.
      await waitFor(() =>
        expect(
          document.getElementById('limits')?.classList.contains('is-highlighted'),
        ).toBe(true),
      )
      expect(scrollIntoView).toHaveBeenCalled()

      // …and the ring is a moment, not a permanent state.
      await waitFor(
        () =>
          expect(
            document.getElementById('limits')?.classList.contains('is-highlighted'),
          ).toBe(false),
        { timeout: 2500 },
      )
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    }
  })

  it('leaves every card unrung when the URL carries no anchor', async () => {
    renderPage('planning')
    const limits = await screen.findByRole('region', { name: 'Contribution limits' })
    expect(limits.classList.contains('is-highlighted')).toBe(false)
  })
})

describe('SettingsPage — loading states (2026-09-13 spec §9)', () => {
  it('stands a ghost of the loaded card until a lazily loaded card has its data', async () => {
    const limits = deferred<LimitsOut>()
    vi.mocked(fetchLimits).mockReturnValue(limits.promise)
    renderPage('planning')
    const card = await waitFor(() => {
      const el = document.getElementById('limits')
      expect(el).not.toBeNull()
      return el as HTMLElement
    })
    const ghost = card.querySelector('.settings-ghost') as HTMLElement
    expect(ghost).not.toBeNull()
    expect(ghost.dataset.ghostHeight).toBe('415')
    expect(within(card).getByRole('status').textContent).toBe('Loading…')
    expect(card.querySelector('form')).toBeNull()
    expect(card.querySelector('.empty-note')).toBeNull()
    await act(async () => {
      limits.resolve({ year: new Date().getFullYear(), items: [] })
    })
    expect(card.querySelector('.settings-ghost')).toBeNull()
    expect(card.querySelector('form')).not.toBeNull()
  })

  it('ghosts every Data card while it loads and never prints the old Loading… note', async () => {
    const snapshots = deferred<SnapshotEntry[]>()
    vi.mocked(fetchSnapshots).mockReturnValue(snapshots.promise)
    renderPage('data')
    const backups = await waitFor(() => {
      const el = document.getElementById('backups')
      expect(el).not.toBeNull()
      return el as HTMLElement
    })
    expect((backups.querySelector('.settings-ghost') as HTMLElement).dataset.ghostHeight).toBe('313')
    expect(screen.queryByText('Loading…', { selector: '.empty-note' })).toBeNull()
    await act(async () => {
      snapshots.resolve([])
    })
    expect(backups.querySelector('.settings-ghost')).toBeNull()
  })

  it('warms a task’s data on tab hover or focus, once, so the click finds it already loaded', async () => {
    renderPage()
    await waitFor(() => expect(document.getElementById('accounts')).not.toBeNull())

    // Household mounted, so its roster is already on the wire once. The cards mount when the
    // page's /settings gate answers — a render outside act, whose mount effects (the fetches)
    // React runs a scheduler task AFTER the one that put #accounts in the DOM: wait for the
    // fetch itself, and only then check what must NOT have been fetched (read earlier, those two
    // would hold before any mount effect had run at all).
    await waitFor(() => expect(vi.mocked(fetchHousehold)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(fetchProfiles)).not.toHaveBeenCalled()
    expect(vi.mocked(fetchLimits)).not.toHaveBeenCalled()

    fireEvent.pointerOver(screen.getByRole('tab', { name: 'Planning' }))
    expect(vi.mocked(fetchProfiles)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetchLimits)).toHaveBeenCalledTimes(1)
    // ...but NOT /household: Household is the section on screen and can save a person, so a prime
    // parked here could hand Planning a pre-edit roster (settingsPrefetch.ts's WRITERS, P4 review).
    expect(vi.mocked(fetchHousehold)).toHaveBeenCalledTimes(1)
    // Again, and by keyboard: still once per section.
    fireEvent.pointerOver(screen.getByRole('tab', { name: 'Planning' }))
    fireEvent.focus(screen.getByRole('tab', { name: 'Planning' }))
    expect(vi.mocked(fetchProfiles)).toHaveBeenCalledTimes(1)
    // The section on screen is never primed: its cards have fetched.
    fireEvent.pointerOver(screen.getByRole('tab', { name: 'Household' }))
    expect(vi.mocked(fetchCategories)).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('tab', { name: 'Planning' }))
    await screen.findByLabelText('Withdrawal rate (% / year)')
    // The cards took the primed promises instead of asking again.
    expect(vi.mocked(fetchProfiles)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetchLimits)).toHaveBeenCalledTimes(1)
  })
})

it('summarizes the health and verification results separately from stored snapshots', async () => {
  vi.mocked(fetchSystemStatus).mockResolvedValue({
    ...SYSTEM, backup: { last_success_at: '2026-09-04T09:00:00Z', object_key: 'backup', size: '8M' },
  })
  renderPage('data')
  const overview = within(await screen.findByRole('group', { name: 'Data status' }))
  expect(await overview.findByText('Verification unknown')).toBeTruthy()
  expect(await overview.findByText('No issues')).toBeTruthy()
  expect(await overview.findByText('None yet')).toBeTruthy()
  expect(overview.getByRole('link', { name: /Latest snapshot/ }).getAttribute('href')).toMatch(/#backups$/)
  expect(overview.getByRole('link', { name: /Database backup/ }).getAttribute('href')).toMatch(/#system$/)
})

it('keeps partial refresh, configured key and missing feed distinct', async () => {
  vi.mocked(fetchSystemStatus).mockResolvedValue({
    ...SYSTEM, prices: { ...SYSTEM.prices, last: { at: '2026-09-02T12:00:00Z', trigger: 'manual',
      updated: 3, failed: { ABC: 'No price' }, skipped_manual: 0, history_appended: false } },
  })
  renderPage('integrations')
  const overview = within(await screen.findByRole('group', { name: 'Integration status' }))
  expect(await overview.findByText('Partial refresh')).toBeTruthy()
  expect(await overview.findByText('Configured')).toBeTruthy()
  expect(overview.queryByText('Key verified')).toBeNull()
  // The calendar feed and account connections are both not set up here, each saying so.
  expect(await overview.findAllByText('Not set up')).toHaveLength(2)
  expect(overview.getAllByRole('link')).toHaveLength(4)
})
