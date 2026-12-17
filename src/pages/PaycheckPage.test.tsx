import { readFileSync } from 'node:fs'
import path from 'node:path'
import { undoBatch } from '../api/lifecycle'
import ToastProvider from '../components/ToastProvider'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Link, MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { ApiError } from '../api/client'
import type {
  HouseholdOut,
  PaycheckBreakdownOut,
  PaycheckProfileListItem,
  PaycheckProfileOut,
} from '../types/api'
import { clearSnapshots, getSnapshot, setSnapshot } from '../api/snapshotCache'
import PaycheckPage from './PaycheckPage'
import { expectInDocumentOrder } from '../testing/domOrder'
import { readAssistantView } from '../components/assistant/viewState'
import DetailPanelProvider from '../components/details/DetailPanelProvider'
import { ConfirmProvider } from '../components/feedback/confirm'
import { installRealisticFocus } from '../testing/realisticFocus'

// Every request is stubbed.
vi.mock('../api/paycheck', () => ({
  fetchProfiles: vi.fn(),
  createProfile: vi.fn(),
  updateProfile: vi.fn(),
  deleteProfile: vi.fn(),
  fetchBreakdown: vi.fn(),
  previewPaycheck: vi.fn(),
}))
// The chips' source. Mocked because the page now fetches it on mount: unmocked, the real
// client would reach `fetch` in jsdom and the isolated-fetch catch would swallow a network
// error on every test in this file.
vi.mock('../api/household', () => ({ fetchHousehold: vi.fn() }))
// echarts needs a real canvas and is NEVER rendered in jsdom (house law) — the flow
// card's geometry is pinned in paycheckSankeyOptions.test.ts; this marker only says
// whether the chart is up and which nodes it carries. The async factory keeps the JSX
// runtime out of vi.mock's hoisted scope.
vi.mock('../components/EChart', async () => {
  const { createElement } = await import('react')
  return {
    default: ({
      option,
      ariaLabel,
      animateEntrance = true,
    }: {
      option: { series?: { data?: { name?: string }[] }[] }
      ariaLabel?: string
      animateEntrance?: boolean
    }) =>
      createElement('div', {
        'data-testid': 'echart',
        'aria-label': ariaLabel,
        'data-nodes': (option.series?.[0]?.data ?? []).map((n) => n.name ?? '').join(','),
        // A cached paint must render still (2026-08-27 spec §1).
        'data-animate': String(animateEntrance),
      }),
  }
})
import {
  createProfile,
  deleteProfile,
  fetchBreakdown,
  fetchProfiles,
  previewPaycheck,
  updateProfile,
} from '../api/paycheck'
import { fetchHousehold } from '../api/household'

// --- fixtures -------------------------------------------------------------------------
// The 2026 profile and its eleven lines are the Workbook reference (plan §"Paycheck
// Modeler": salary 188930, 24 periods, trad .13, roth 0, after-tax .03, espp .11,
// withholding 0.334009167, d&v 12.50, HSA 100 -> gross 7872.08 ... net 3384.16, monthly
// 6768.33), sanctioned for golden fixtures. The 2025 row is INVENTED — it exists so the
// table has two rows and the profile switch has somewhere to go.

// Typed as the LIST item (2026-09-06 spec §2.3): `GET /paycheck/profiles` is the only route
// that computes `in_force`, and this is the payload that route answers with.
const profile2026: PaycheckProfileListItem = {
  id: 1,
  person_id: 1,
  effective_date: '2026-01-01',
  annual_salary: '188930.00',
  pay_periods_per_year: 24,
  trad_401k_pct: '0.130000000',
  roth_401k_pct: '0.000000000',
  after_tax_401k_pct: '0.030000000',
  espp_pct: '0.110000000',
  withholding_pct: '0.334009167',
  dental_vision_per_check: '12.50',
  hsa_per_check: '100.00',
  hsa_coverage: 'self',
  match_rate_1: '1.000000000',
  match_band_1: '6000.00',
  match_rate_2: '0.500000000',
  match_band_2: '11000.00',
  hsa_employer_annual: '2000.00',
  hsa_employer_per_dependent: '500.00',
  hsa_dependents: 0,
  // Nothing entered: absent is not zero, so the Taxes card cannot split this household's
  // balance until a paystub says otherwise.
  fed_withholding_pct: null,
  state_withholding_pct: null,
  notes: null,
  in_force: true,
}

const profile2025: PaycheckProfileListItem = {
  id: 2,
  person_id: 1,
  effective_date: '2025-01-01',
  annual_salary: '162000.00',
  pay_periods_per_year: 24,
  trad_401k_pct: '0.100000000',
  roth_401k_pct: '0.000000000',
  after_tax_401k_pct: '0.020000000',
  espp_pct: '0.150000000',
  withholding_pct: '0.310000000',
  dental_vision_per_check: '11.00',
  hsa_per_check: '75.00',
  hsa_coverage: 'self',
  match_rate_1: '1.000000000',
  match_band_1: '6000.00',
  match_rate_2: '0.500000000',
  match_band_2: '11000.00',
  hsa_employer_annual: '2000.00',
  hsa_employer_per_dependent: '500.00',
  hsa_dependents: 0,
  fed_withholding_pct: null,
  state_withholding_pct: null,
  notes: '2025 comp',
  in_force: false,
}

// effective_date DESC, the order the router answers in.
const PROFILES = [profile2026, profile2025]

// The Try it card's payload is the sandbox's own business (TryItPanel.test.tsx pins every
// figure); here the lines only have to be present, so one flat block stands in for all six.
const PREVIEW_LINES = {
  gross: '0.00', trad_401k: '0.00', dental_vision: '0.00', hsa: '0.00', taxable: '0.00', withholding: '0.00',
  post_tax: '0.00', roth_401k: '0.00', after_tax_401k: '0.00', espp: '0.00', net_pay: '0.00', savings: '0.00',
}

function previewOf(profile: PaycheckProfileOut) {
  const block = { baseline: PREVIEW_LINES, scenario: PREVIEW_LINES, delta: PREVIEW_LINES }
  return {
    profile,
    per_check: block,
    monthly: block,
    annual: block,
    pace: { baseline: [], scenario: [] },
    changed: [],
    warnings: [],
  }
}

function breakdownOf(
  profile: PaycheckProfileOut,
  over: Partial<PaycheckBreakdownOut> = {},
): PaycheckBreakdownOut {
  return {
    profile,
    gross: '7872.08',
    trad_401k: '1023.37',
    dental_vision: '12.50',
    hsa: '100.00',
    taxable: '6736.21',
    withholding: '2249.96',
    post_tax: '4486.26',
    roth_401k: '0.00',
    after_tax_401k: '236.16',
    espp: '865.93',
    net_pay: '3384.16',
    monthly_net: '6768.33',
    employer_match: '479.17',
    warnings: [],
    // The honest default for fixtures that are not about the strip — PacePanel renders
    // nothing at all for an empty list.
    pace: [],
    ...over,
  }
}

// A visibly different waterfall, for the switch tests.
const breakdown2025 = breakdownOf(profile2025, {
  gross: '6750.00',
  trad_401k: '675.00',
  dental_vision: '11.00',
  hsa: '75.00',
  taxable: '5989.00',
  withholding: '1856.59',
  post_tax: '4132.41',
  roth_401k: '0.00',
  after_tax_401k: '135.00',
  espp: '1012.50',
  net_pay: '2984.91',
  monthly_net: '5969.82',
})

const ME = { id: 1, name: 'Me', is_primary: true }
const SAM = { id: 2, name: 'Sam', is_primary: false }

// The DEFAULT arrangement is one person: every test written before this batch is therefore
// the pre-batch page, unchanged, and the two-earner tests opt in explicitly.
function household(over: Partial<HouseholdOut> = {}): HouseholdOut {
  return { people: [ME], marriage_date: null, ...over }
}

const samProfile: PaycheckProfileListItem = {
  id: 3,
  person_id: SAM.id,
  effective_date: '2026-03-01',
  annual_salary: '120000.00',
  pay_periods_per_year: 24,
  trad_401k_pct: '0.060000000',
  roth_401k_pct: '0.000000000',
  after_tax_401k_pct: '0.000000000',
  espp_pct: '0.000000000',
  withholding_pct: '0.280000000',
  dental_vision_per_check: '9.00',
  hsa_per_check: '0.00',
  hsa_coverage: 'none',
  match_rate_1: '1.000000000',
  match_band_1: '6000.00',
  match_rate_2: '0.500000000',
  match_band_2: '11000.00',
  hsa_employer_annual: '2000.00',
  hsa_employer_per_dependent: '500.00',
  hsa_dependents: 0,
  fed_withholding_pct: null,
  state_withholding_pct: null,
  notes: 'Sam base',
  in_force: true,
}

// effective_date DESC across BOTH people — the one ordered list the router answers with.
const TWO_PERSON_PROFILES = [samProfile, profile2026, profile2025]

const samBreakdown = breakdownOf(samProfile, {
  gross: '5000.00',
  trad_401k: '300.00',
  dental_vision: '9.00',
  hsa: '0.00',
  taxable: '4691.00',
  withholding: '1400.00',
  post_tax: '3291.00',
  roth_401k: '0.00',
  after_tax_401k: '0.00',
  espp: '0.00',
  net_pay: '2615.67',
  monthly_net: '5231.34',
})

/**
 * Routes each breakdown request the way the server would: the partner's id answers with
 * Sam's check, a pinned 2025 id with the 2025 one, everything else with the primary's
 * in-force check. `sam` may be an Error — that is the "partner has no profile in force"
 * case the household tile has to degrade on.
 */
function routeBreakdowns(sam: PaycheckBreakdownOut | Error = samBreakdown) {
  vi.mocked(fetchBreakdown).mockImplementation((profileId?: number, personId?: number) => {
    if (personId === SAM.id) {
      return sam instanceof Error ? Promise.reject(sam) : Promise.resolve(sam)
    }
    if (profileId === profile2025.id) return Promise.resolve(breakdown2025)
    return Promise.resolve(breakdownOf(profile2026))
  })
}

/** The two-earner arrangement: both people, both timelines, routed breakdowns. */
function twoEarners(sam: PaycheckBreakdownOut | Error = samBreakdown) {
  vi.mocked(fetchHousehold).mockResolvedValue(household({ people: [ME, SAM] }))
  vi.mocked(fetchProfiles).mockResolvedValue(TWO_PERSON_PROFILES)
  routeBreakdowns(sam)
}

// --- helpers --------------------------------------------------------------------------

/** What the URL says after the scope row has had its way with it. */
function LocationProbe() {
  const location = useLocation()
  return <span data-testid="location">{`${location.pathname}${location.search}`}</span>
}

/**
 * The page as the app mounts it (App.tsx), under a real router entry — the scope row reads the owner
 * off the URL. The detail panel provider sits around the page: it holds the dialog layer the profile
 * form opens in (2026-12-09 dialog surfaces spec §4 row #10). The toasts option puts the app's toast region
 * above the router, for the tests that read a delete's toast or press its Undo; the others leave it
 * out, since its always-present live region would answer their "no alert on the page" checks.
 */
function renderPage(entry = '/paycheck', { toasts = false }: { toasts?: boolean } = {}) {
  // The confirm provider stands above the detail panel provider, as in App.tsx: it asks before an
  // unsaved edit is put away (2026-12-09 dialog polish D35).
  const page = (
    <MemoryRouter initialEntries={[entry]}>
      <ConfirmProvider>
        <DetailPanelProvider>
          <PaycheckPage />
          <LocationProbe />
        </DetailPanelProvider>
      </ConfirmProvider>
    </MemoryRouter>
  )
  return render(toasts ? <ToastProvider>{page}</ToastProvider> : page)
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const type = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } })

// The profile form opens on demand in a dialog (2026-12-09 dialog surfaces spec §4 row #10), from the
// "+ New profile" slot under the history, a row's Edit, or an Apply. Closed, it is never unmounted: it
// waits in the provider's hidden holder, its own `hidden` set. Role queries skip it there, but label
// queries still find its boxes — so a test that types into the form opens it first and proves it is open.
const profileForm = () => document.querySelector<HTMLFormElement>('form.paycheck-form')!
const newProfileSlot = () => screen.getByRole('button', { name: /^\+ New profile/ })
/** The dialog on screen, or null. Its accessible name is its title: "New profile" / "Edit profile". */
const profileDialog = () => screen.queryByRole('dialog')
async function openNewProfile() {
  fireEvent.click(newProfileSlot())
  expect(profileForm().hidden).toBe(false)
  expect(screen.getByRole('dialog', { name: 'New profile' }).contains(profileForm())).toBe(true)
  // Whatever the opening sets off in a microtask (a reveal) lands before the test goes on.
  await act(async () => {})
}

/**
 * Element.prototype.scrollIntoView as a spy for one test, the real one (jsdom has none) put back as the
 * test finishes, so no later test inherits the stub. It is how "nothing scrolled the page behind the
 * dialog" is sayable (PortfolioPage.test.tsx carries the same note).
 */
function stubScrollIntoView() {
  const intoView = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
  const scrollIntoView = vi.fn()
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, writable: true, value: scrollIntoView })
  onTestFinished(() => {
    if (intoView) Object.defineProperty(Element.prototype, 'scrollIntoView', intoView)
    else Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  })
  return scrollIntoView
}

/**
 * Whether the Profiles tab was showing each time the date took the caret: the dialog a press elsewhere
 * asks for (an Apply, the Summary's "Add a profile") must open over the tab it belongs to. The tab's
 * panel is looked up as the date focuses, not before, since a tab never visited renders no panel at all.
 * Call `restore` in the test, in a `finally`: afterEach restores the realistic focus this spy wraps, and
 * a spy restored after it would put the wrapped one back for every later test.
 */
function watchProfilesTabAsTheDateFocuses() {
  const panelId = screen.getByRole('tab', { name: 'Profiles' }).getAttribute('aria-controls')!
  const realFocus = HTMLElement.prototype.focus
  const showing: (boolean | 'no panel')[] = []
  const spy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
    if (this.id === 'paycheck-effective-date') {
      const panel = document.getElementById(panelId)
      showing.push(panel === null ? 'no panel' : !panel.hidden)
    }
    realFocus.call(this, options)
  })
  return { showing, restore: () => spy.mockRestore() }
}

// The scrim, as a browser keeps it (spec §2.2): while a dialog is open the page behind it is inert, and
// no press or keystroke reaches it; a closed form waits in the hidden holder, where nothing can be typed.
// jsdom still delivers both, so a test that pressed a row's control under an open dialog, or typed into
// the parked form, would pass on a page no reader can drive. Each such event is noted and fails the test.
const throughTheScrim: string[] = []
function noteThroughTheScrim(event: Event) {
  const target = event.target
  if (!(target instanceof Element) || target.closest('[inert], .dialog-holder') === null) return
  throughTheScrim.push(`${event.type} on ${target.getAttribute('aria-label') ?? target.getAttribute('name') ?? (target.id || target.tagName)}`)
}
const SCRIM_EVENTS = ['click', 'keydown', 'input', 'change'] as const

/**
 * The value beside a waterfall label. The same words also head a table column and label a
 * form box, so the lookup is anchored on the definition TERM — the one element that only
 * the waterfall has.
 */
function line(label: string): string {
  const term = screen.getAllByText(label).find((el) => el.tagName === 'DT')
  expect(term).toBeTruthy()
  return term?.nextElementSibling?.textContent ?? ''
}

// The waterfall's own NET PAY line — the figure also stands in the tile row now (2026-09-25 polish §4.5).
const netPayShows = (figure: string) => waitFor(() => expect(line('Net pay')).toBe(figure))
const netPayLanded = () => netPayShows('$3,384.16')

vi.mock('../api/lifecycle', () => ({ undoBatch: vi.fn().mockResolvedValue({}) }))

const confirmSpy = vi.spyOn(window, 'confirm')

it('opens the full table on the current profile and separates comparing from following its date', async () => {
  renderPage('/paycheck?section=profiles')
  const current = await screen.findByRole('radio', { name: 'Compare profile effective Jan 1, 2026' })
  const first = screen.getByRole('radio', { name: 'Compare profile effective Jan 1, 2025' })
  expect((current as HTMLInputElement).checked).toBe(true)
  expect(screen.queryByRole('button', { name: 'Timeline' })).toBeNull()
  expect(screen.getByRole('group', { name: 'Jump to profile columns' })).toBeTruthy()
  const panel = screen.getByLabelText('Profile comparison')
  expect(panel.textContent).toContain('$162,000.00')
  expect(panel.textContent).toContain('$188,930.00')
  expect(panel.textContent).toContain('+$26,930.00')
  expect(panel.textContent).toContain('+3 pp')
  expect(panel.textContent).toContain('−4 pp')
  const requests = vi.mocked(fetchBreakdown).mock.calls.length
  fireEvent.click(first.closest('tr')!.querySelector('td.num')!)
  expect(panel.textContent).toContain('Initial profile')
  expect((first as HTMLInputElement).checked).toBe(true)
  expect(vi.mocked(fetchBreakdown).mock.calls).toHaveLength(requests)
  fireEvent.click(screen.getByRole('button', { name: 'Hide comparison' }))
  expect(screen.queryByLabelText('Profile comparison')).toBeNull()
  fireEvent.click(current)
  expect(screen.getByLabelText('Profile comparison').textContent).toContain('What changed')
  fireEvent.click(screen.getByRole('button', { name: 'Show the breakdown for Jan 1, 2025' }))
  expect((current as HTMLInputElement).checked).toBe(true)
  await waitFor(() => expect(vi.mocked(fetchBreakdown).mock.calls.at(-1)?.[0]).toBe(profile2025.id))
})

it('compares each person against the immediately earlier date and distinguishes a missing rate from zero', async () => {
  vi.mocked(fetchProfiles).mockResolvedValueOnce([
    { ...profile2026, id: 3, in_force: false, effective_date: '2090-01-01' },
    { ...profile2026, fed_withholding_pct: '0.000000000' },
    { ...profile2025, id: 4, person_id: 2, annual_salary: '999.00', effective_date: '2025-12-01' },
    profile2025,
  ])
  renderPage('/paycheck?section=profiles')
  const panel = await screen.findByLabelText('Profile comparison')
  expect(panel.textContent).toContain('Jan 1, 2026 vs Jan 1, 2025')
  expect(panel.textContent).not.toContain('$999.00')
  const rate = within(panel).getByText('Federal withholding').closest('div')!
  expect(rate.textContent).toContain('Not entered')
  expect(rate.textContent).toContain('0%')
  expect(rate.querySelector('.profile-delta')).toBeNull()
  fireEvent.click(screen.getByRole('radio', { name: 'Compare profile effective Jan 1, 2090' }))
  expect(panel.textContent).toContain('Jan 1, 2090 vs Jan 1, 2026')
})

it('labels unchanged consecutive profiles without fabricating a delta', async () => {
  vi.mocked(fetchProfiles).mockResolvedValueOnce([
    profile2026, { ...profile2026, id: 4, in_force: false, effective_date: '2025-06-01' },
  ])
  renderPage('/paycheck?section=profiles')
  const panel = await screen.findByLabelText('Profile comparison')
  expect(panel.textContent).toContain('No settings changed')
  expect(panel.querySelector('.profile-delta')).toBeNull()
})

it('focuses a newly created profile after its list reloads', async () => {
  vi.mocked(fetchProfiles).mockResolvedValueOnce([profile2025]).mockResolvedValueOnce(PROFILES)
  renderPage('/paycheck?section=profiles')
  await screen.findByLabelText('Effective date')
  await openNewProfile()
  type('Effective date', '2026-01-01')
  fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
  const edit = await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
  await waitFor(() => expect(document.activeElement).toBe(edit))
  expect(edit.closest('tr')?.hasAttribute('data-flash')).toBe(true)
  // The add's save closed the dialog (spec D15): the saved row, revealed and flashed, is the answer.
  expect(profileDialog()).toBeNull()
  expect(profileForm().hidden).toBe(true)
})

it('reveals the profile effective date and returns Escape to its row', async () => {
  renderPage('/paycheck?section=profiles')
  const edit = (await screen.findAllByRole('button', { name: /^Edit the profile effective/ })).at(-1)!
  fireEvent.click(edit)
  await waitFor(() => expect(document.activeElement).toBe(field('Effective date')))
  expect(edit.closest('tr')?.getAttribute('aria-current')).toBe('true')
  // The dialog's Escape (the provider's, the only one) cancels the edit through onCancelEdit.
  fireEvent.keyDown(field('Effective date'), { key: 'Escape' })
  expect(profileDialog()).toBeNull()
  expect(edit.closest('tr')?.hasAttribute('aria-current')).toBe(false)
  expect(document.activeElement).toBe(edit)
})

it('restores the original profile id and focuses it after its reload', async () => {
  vi.mocked(fetchProfiles).mockResolvedValueOnce(PROFILES).mockResolvedValueOnce([profile2026]).mockResolvedValueOnce(PROFILES)
  renderPage('/paycheck?section=profiles', { toasts: true })
  const remove = await screen.findByRole('button', { name: 'Delete the profile effective Jan 1, 2025' })
  remove.focus()
  fireEvent.click(remove)
  await screen.findByText('Deleted the profile effective Jan 1, 2025')
  expect(screen.queryByRole('button', { name: 'Edit the profile effective Jan 1, 2025' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  await screen.findByText('Restored the profile effective Jan 1, 2025')
  const row = screen.getByRole('button', { name: 'Edit the profile effective Jan 1, 2025' }).closest('tr')!
  expect(row.getAttribute('data-profile-id')).toBe('2')
  // The restored row's kebab: Delete sat in its menu (2026-12-16 secondary tabs UX spec §3.2).
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions for the profile effective Jan 1, 2025' }))
  expect(row.hasAttribute('data-flash')).toBe(true)
  expect(undoBatch).toHaveBeenCalledWith('profile-batch')
  expect(createProfile).not.toHaveBeenCalled()
})

it('keeps profile validation beside Save and focuses its named field', async () => {
  renderPage('/paycheck?section=profiles')
  await screen.findByLabelText('Effective date')
  await openNewProfile()
  type('Effective date', '2027-01-01')
  type('Pay periods per year', '0')
  fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
  const error = await screen.findByText(/pay_periods_per_year must be between/)
  expect(error.closest('.paycheck-form-actions')).not.toBeNull()
  // A refusal keeps the dialog open, its sentence in the foot under the submit.
  expect(screen.getByRole('dialog', { name: 'New profile' }).contains(error)).toBe(true)
  await waitFor(() => expect(document.activeElement).toBe(field('Pay periods per year')))
  type('Pay periods per year', '24')
  expect(screen.queryByText(/pay_periods_per_year must be between/)).toBeNull()
})

it('does not show the Summary breakdown ghost on a Profiles deep link', async () => {
  vi.mocked(fetchBreakdown).mockReturnValue(new Promise(() => {}))
  renderPage('/paycheck?section=profiles')
  await screen.findAllByRole('button', { name: /^Edit the profile effective/ })
  expect(screen.queryByLabelText('Loading the breakdown…')).toBeNull()
})

// A browser's focus rules (2026-12-09 dialog surfaces I7): focus() does nothing on an element that is
// detached, inert or inside a hidden holder, so a caret handed to the parked form or to the page
// behind an open dialog fails here as it does on screen.
let restoreFocus: () => void = () => {}

beforeEach(() => {
  restoreFocus = installRealisticFocus()
  throughTheScrim.length = 0
  for (const type of SCRIM_EVENTS) document.addEventListener(type, noteThroughTheScrim, true)
  clearSnapshots()
  // The scope remembers the owner across pages (useScope's localStorage mirror); a chip
  // pressed in one test would otherwise decide which person the next one opens on.
  localStorage.clear()
  vi.mocked(fetchHousehold).mockResolvedValue(household())
  vi.mocked(fetchProfiles).mockResolvedValue(PROFILES)
  vi.mocked(fetchBreakdown).mockResolvedValue(breakdownOf(profile2026))
  vi.mocked(createProfile).mockResolvedValue(profile2026)
  vi.mocked(updateProfile).mockResolvedValue(profile2026)
  vi.mocked(deleteProfile).mockResolvedValue({ batchId: 'profile-batch' })
  confirmSpy.mockReturnValue(true)
})

afterEach(() => {
  for (const type of SCRIM_EVENTS) document.removeEventListener(type, noteThroughTheScrim, true)
  cleanup()
  restoreFocus()
  vi.clearAllMocks()
  // Read last, so the cleanup above runs whatever it says.
  expect(throughTheScrim.splice(0), 'a press or keystroke behind the dialog, or in the parked form').toEqual([])
})

describe('Paycheck source-link arrivals', () => {
  it('waits for ownership validation and opens the exact historical profile without painting the current check first', async () => {
    const people = deferred<HouseholdOut>()
    const rows = deferred<PaycheckProfileListItem[]>()
    vi.mocked(fetchHousehold).mockReturnValue(people.promise)
    vi.mocked(fetchProfiles).mockReturnValue(rows.promise)
    routeBreakdowns()
    setSnapshot('paycheck:breakdown:current', breakdownOf(profile2026))
    renderPage('/paycheck?owner=1&profile=2')
    expect(fetchBreakdown).not.toHaveBeenCalled()
    expect(screen.queryByText('$3,384.16')).toBeNull()
    expect(readAssistantView().profile).toBeNull()
    await act(async () => { people.resolve(household()); rows.resolve(PROFILES) })
    expect(await screen.findByText('Per-check breakdown — effective Jan 1, 2025')).toBeTruthy()
    expect(fetchBreakdown).toHaveBeenCalledExactlyOnceWith(2, undefined)
    expect(screen.getByRole('tab', { name: 'Summary' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByTestId('location').textContent).toContain('owner=1')
    expect(screen.getByTestId('location').textContent).not.toContain('profile=')
    expect(readAssistantView()).toMatchObject({ owner: 1, person: 1, profile: 2 })
  })

  it('rejects a profile belonging to a different owner and explains the fallback', async () => {
    twoEarners()
    renderPage('/paycheck?owner=2&section=summary&profile=2')
    expect(await screen.findByText('That profile is not available for the selected person. Showing the current profile.')).toBeTruthy()
    expect(await screen.findByText('Per-check breakdown — effective Mar 1, 2026')).toBeTruthy()
    expect(vi.mocked(fetchBreakdown).mock.calls.some(([profile]) => profile === 2)).toBe(false)
  })

  it('applies a new historical source link while the page is already open', async () => {
    routeBreakdowns()
    render(<MemoryRouter initialEntries={['/paycheck?owner=1&section=summary']}><PaycheckPage /><Link to="/paycheck?owner=1&section=summary&profile=2">Open prior check</Link></MemoryRouter>)
    await screen.findByText('Per-check breakdown — effective Jan 1, 2026')
    fireEvent.click(screen.getByRole('link', { name: 'Open prior check' }))
    expect(await screen.findByText('Per-check breakdown — effective Jan 1, 2025')).toBeTruthy()
    expect(fetchBreakdown).toHaveBeenLastCalledWith(2, undefined)
  })

  it('returns to the current profile when an invalid arrival follows a historical check', async () => {
    routeBreakdowns()
    render(<MemoryRouter initialEntries={['/paycheck?owner=1&profile=2']}><PaycheckPage /><Link to="/paycheck?owner=1&profile=missing">Open unavailable check</Link></MemoryRouter>)
    await screen.findByText('Per-check breakdown — effective Jan 1, 2025')
    fireEvent.click(screen.getByRole('link', { name: 'Open unavailable check' }))
    expect(await screen.findByText('That profile link is invalid. Showing the current profile.')).toBeTruthy()
    expect(await screen.findByText('Per-check breakdown — effective Jan 1, 2026')).toBeTruthy()
    expect(fetchBreakdown).toHaveBeenLastCalledWith(undefined, undefined)
  })
})

describe('PaycheckPage — the waterfall', () => {
  it('renders the eleven golden lines and the monthly tile, nothing re-derived', async () => {
    // Seeded so the paint is a CACHED one: the Monthly-net hero counts up on fresh paints
    // only (spec §8), and a settling number is not a string this test can pin. The
    // revalidation below still goes out — and lands the identical payload.
    setSnapshot('paycheck:breakdown:current', breakdownOf(profile2026))
    renderPage('/paycheck?section=summary')

    await netPayLanded()
    expect(line('Gross')).toBe('$7,872.08')
    expect(line('Traditional 401(k)')).toBe('$1,023.37')
    expect(line('Dental & vision')).toBe('$12.50')
    expect(line('HSA')).toBe('$100.00')
    expect(line('Taxable')).toBe('$6,736.21')
    expect(line('Withholding')).toBe('$2,249.96')
    expect(line('Post-tax')).toBe('$4,486.26')
    expect(line('Roth 401(k)')).toBe('$0.00')
    expect(line('After-tax 401(k)')).toBe('$236.16')
    expect(line('ESPP')).toBe('$865.93')
    // The authoritative one: the displayed lines above do NOT reconcile to it by a cent
    // (4486.26 - 236.16 - 865.93 = 3384.17), which is exactly why none of them is added up
    // on this side of the wire.
    expect(line('Net pay')).toBe('$3,384.16')
    expect(screen.getByText('Monthly net')).toBeTruthy()
    expect(screen.getByText('$6,768.33')).toBeTruthy()

    // The panel says whose waterfall it is, so a stale one can never pass for another's.
    expect(screen.getByText('Per-check breakdown — effective Jan 1, 2026')).toBeTruthy()
    // The default profile is the SERVER's: no id goes out on the first request.
    expect(vi.mocked(fetchBreakdown).mock.calls[0][0]).toBeUndefined()
  })

  // 2026-09-25 polish spec §4.5: the match is the Summary row's fourth tile — outside the pay the
  // waterfall adds up — where a line under the waterfall said it before.
  it('names the employer match in its own tile, outside the pay it adds up', async () => {
    vi.mocked(fetchBreakdown).mockResolvedValue(breakdownOf(profile2026, { employer_match: '479.17' }))
    renderPage('/paycheck?section=summary')
    const match = (await screen.findByText('Employer match per check')).closest('.stat-tile') as HTMLElement
    await waitFor(() => expect(match.querySelector('.stat-value')?.textContent).toBe('$479.17'))
    expect(match.querySelector('.stat-delta')?.textContent).toBe('not part of your pay')
    // The line under the waterfall said the same thing twice over; the tile says it once.
    expect(screen.queryByText(/per check, not part of your pay/)).toBeNull()
    cleanup()
    // The second render must start cold: the first render's snapshot still carries the $479.17
    // match, so the tile could resolve on that cached paint before the fresh answer lands (a
    // load-sensitive flake, 2026-09-23 integration).
    clearSnapshots()
    // No policy: the tile says so rather than printing a deduction-shaped "+$0.00".
    vi.mocked(fetchBreakdown).mockResolvedValue(breakdownOf(profile2026, { employer_match: '0.00' }))
    renderPage('/paycheck?section=summary')
    const none = (await screen.findByText('Employer match per check')).closest('.stat-tile') as HTMLElement
    await waitFor(() => expect(none.querySelector('.stat-value')?.textContent).toBe('$0.00'))
    expect(none.querySelector('.stat-delta')?.textContent).toBe('no employer match')
  })

  it('marks the net-pay line as the one that counts', async () => {
    renderPage('/paycheck?section=summary')
    await netPayLanded()

    const net = screen.getAllByText('Net pay').find((el) => el.tagName === 'DT')
    expect(net?.parentElement?.className).toContain('is-net')
  })

  it('renders the engine’s warnings as advice, not as an error', async () => {
    vi.mocked(fetchBreakdown).mockResolvedValue(
      breakdownOf(profile2026, {
        net_pay: '-120.00',
        warnings: ['contribution percentages exceed 100%', 'net pay is negative'],
      }),
    )
    renderPage('/paycheck?section=summary')

    expect(await screen.findByText('contribution percentages exceed 100%')).toBeTruthy()
    expect(screen.getByText('net pay is negative')).toBeTruthy()
    // Advisory: nothing failed, so no alert is raised over the page.
    expect(screen.queryByRole('alert')).toBeNull()
    expect(line('Net pay')).toBe('-$120.00')
  })

  it('refetches the breakdown for the profile whose row is chosen', async () => {
    vi.mocked(fetchBreakdown)
      .mockResolvedValueOnce(breakdownOf(profile2026))
      .mockResolvedValueOnce(breakdown2025)
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')

    fireEvent.click(screen.getByRole('button', { name: 'Show the breakdown for Jan 1, 2025' }))

    await waitFor(() => expect(vi.mocked(fetchBreakdown)).toHaveBeenCalledTimes(2))
    // The id the client turns into ?profile_id= (src/api/paycheck.ts owns the query string).
    expect(vi.mocked(fetchBreakdown).mock.calls[1][0]).toBe(2)
    await netPayShows('$2,984.91')
    expect(screen.getByText('Per-check breakdown — effective Jan 1, 2025')).toBeTruthy()
    // The profiles list is a separate load: choosing a profile never refetches it.
    expect(vi.mocked(fetchProfiles)).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('tab', { name: 'Profiles' }))
    // Re-clicking the row that is already shown must not spend another request.
    fireEvent.click(screen.getByRole('button', { name: 'Show the breakdown for Jan 1, 2025' }))
    expect(vi.mocked(fetchBreakdown)).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole('tab', { name: 'Profiles' }))
    // ...and there is a way back to whichever profile is in force today.
    fireEvent.click(screen.getByRole('button', { name: 'Show the current profile' }))
    await waitFor(() => expect(vi.mocked(fetchBreakdown)).toHaveBeenCalledTimes(3))
    expect(vi.mocked(fetchBreakdown).mock.calls[2][0]).toBeUndefined()
  })

  it('lights up the row the BREAKDOWN is about, not the one that was asked for', async () => {
    // Nothing is pinned on arrival, so the SERVER chooses — and the highlight has to come
    // from its answer. Here it answers with the 2025 profile while the page asked for no
    // profile at all, which is exactly the case a `pinnedId` highlight would get wrong
    // (it would light nothing up, or light up the wrong row after a delete).
    vi.mocked(fetchBreakdown).mockResolvedValue(breakdown2025)
    renderPage('/paycheck?section=summary')
    await netPayShows('$2,984.91')

    expect(vi.mocked(fetchBreakdown).mock.calls[0][0]).toBeUndefined()
    fireEvent.click(screen.getByRole('tab', { name: 'Profiles' }))
    const pressed = (label: string) =>
      screen.getByRole('button', { name: label }).getAttribute('aria-pressed')
    expect(pressed('Show the breakdown for Jan 1, 2025')).toBe('true')
    expect(pressed('Show the breakdown for Jan 1, 2026')).toBe('false')
  })

  it('points at the form when there are no profiles at all', async () => {
    vi.mocked(fetchProfiles).mockResolvedValue([])
    vi.mocked(fetchBreakdown).mockRejectedValue(new ApiError('no paycheck profiles', 404))
    renderPage('/paycheck?section=profiles')

    expect(
      await screen.findByText('no paycheck profiles — add a profile to see the breakdown.'),
    ).toBeTruthy()
    // An empty state, not a failure: no banner and no half-drawn waterfall.
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText('Gross')).toBeNull()
    // The form is one press away, under the empty history (spec D10: it no longer opens by itself),
    // with nothing to copy from.
    expect(profileDialog()).toBeNull()
    await openNewProfile()
    expect(field('Annual salary').value).toBe('')
    expect(field('Pay periods per year').value).toBe('24')
  })

  it('points at the table when the PINNED profile is the one that has gone', async () => {
    // The other 404 on this route: the row was deleted from somewhere else, so the answer
    // is the table, not the form.
    vi.mocked(fetchBreakdown).mockRejectedValue(new ApiError('paycheck profile not found', 404))
    renderPage('/paycheck?section=profiles')

    expect(
      await screen.findByText('paycheck profile not found — choose an available row in Profiles.'),
    ).toBeTruthy()
    expect(screen.getByText('$188,930.00', { selector: '.paycheck-scroll td' })).toBeTruthy()
  })

  it('keeps a breakdown failure off the profiles table', async () => {
    vi.mocked(fetchBreakdown).mockRejectedValue(new ApiError('breakdown unavailable', 503))
    renderPage('/paycheck?section=profiles')

    // A FIRST-load failure: the bare sentence, with no stale cue, because there is no
    // earlier waterfall for one to be about.
    expect(await screen.findByText("Couldn't load the breakdown — the server had a problem (HTTP 503)")).toBeTruthy()
    // Independent loads: the table answered and is untouched.
    expect(screen.getByText('$188,930.00', { selector: '.paycheck-scroll td' })).toBeTruthy()
  })

  it('says the breakdown may be behind when a RELOAD fails, and keeps it on screen', async () => {
    vi.mocked(fetchBreakdown)
      .mockResolvedValueOnce(breakdownOf(profile2026))
      .mockRejectedValueOnce(new ApiError('breakdown unavailable', 503))
    renderPage('/paycheck?section=summary')
    await netPayLanded()

    fireEvent.click(screen.getByRole('tab', { name: 'Profiles' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show the breakdown for Jan 1, 2025' }))

    // The other branch of the same banner: something IS still on screen, so the sentence
    // says so rather than leaving the old figures passing for the ones just asked for.
    expect(
      await screen.findByText(
        "Couldn't load the breakdown — the server had a problem (HTTP 503). Showing earlier data for the breakdown.",
      ),
    ).toBeTruthy()
    // Kept, and still named — which is what makes keeping it honest.
    expect(line('Net pay')).toBe('$3,384.16')
    expect(screen.getByText('Per-check breakdown — effective Jan 1, 2026')).toBeTruthy()
  })
})

describe('PaycheckPage — the profile form', () => {
  it('prefills the new-profile form from the latest profile, percents in percent form', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()

    // The comp-change ritual: everything carries over except the date it takes effect on.
    // Every figure box is an AmountInput, so a BLURRED one shows its formatted echo
    // (display rule §3.3) — the shifted percent strings themselves are what is in state.
    expect(field('Effective date').value).toBe('')
    expect(field('Annual salary').value).toBe('$188,930.00')
    // Pay periods is a whole-number box and stays a plain input.
    expect(field('Pay periods per year').value).toBe('24')
    // 0.130000000 comes back as "13", not 13.000000000000002 — echoed "13%".
    expect(field('Traditional 401(k) %').value).toBe('13%')
    expect(field('Roth 401(k) %').value).toBe('0%')
    expect(field('After-tax 401(k) %').value).toBe('3%')
    expect(field('ESPP %').value).toBe('11%')
    expect(field('Withholding %').value).toBe('33.4009167%')
    expect(field('Dental & vision').value).toBe('$12.50')
    expect(field('HSA').value).toBe('$100.00')
    expect(field('Notes').value).toBe('')

    // The other half of the display rule: focus swaps the echo for the raw state, which is
    // the human-scale percent the wire body shifts. (fireEvent.focus fires React's onFocus,
    // which is all this swap turns on — it does not move activeElement, and need not.)
    fireEvent.focus(field('Traditional 401(k) %'))
    expect(field('Traditional 401(k) %').value).toBe('13')
  })

  it('posts the full profile with every percent shifted, never divided', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()

    type('Effective date', '2026-07-01')
    type('Traditional 401(k) %', '13')
    type('Notes', 'July raise')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))

    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    const body = vi.mocked(createProfile).mock.calls[0][0]
    // 13 / 100 is 0.13 in binary by luck; 33.4009167 / 100 is 0.33400916699999995. String
    // math is what makes BOTH of them exact.
    expect(body.trad_401k_pct).toBe('0.13')
    expect(body).toEqual({
      effective_date: '2026-07-01',
      annual_salary: '188930.00',
      pay_periods_per_year: 24,
      trad_401k_pct: '0.13',
      roth_401k_pct: '0',
      after_tax_401k_pct: '0.03',
      espp_pct: '0.11',
      withholding_pct: '0.334009167',
      dental_vision_per_check: '12.50',
      hsa_per_check: '100.00',
      hsa_coverage: 'self',
      match_rate_1: '1',
      match_band_1: '6000.00',
      match_rate_2: '0.5',
      match_band_2: '11000.00',
      hsa_employer_annual: '2000.00',
      hsa_employer_per_dependent: '500.00',
      hsa_dependents: 0,
      fed_withholding_pct: null,
      state_withholding_pct: null,
      notes: 'July raise',
    })
    // A new profile moves both halves of the page: the list, and which one is in force.
    await waitFor(() => expect(vi.mocked(fetchProfiles)).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(vi.mocked(fetchBreakdown)).toHaveBeenCalledTimes(2))
  })

  it('PATCHes the FULL profile shape, never a delta', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')

    fireEvent.click(
      screen.getByRole('button', { name: 'Edit the profile effective Jan 1, 2026' }),
    )
    expect(field('Effective date').value).toBe('2026-01-01')
    type('Notes', 'Jan 2026 comp')
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))

    await waitFor(() => expect(vi.mocked(updateProfile)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updateProfile).mock.calls[0][0]).toBe(1)
    // Task 4 review M6's binding: the router validates the MERGED profile, so a delta
    // PATCH would 422 on a stored field this form never touched.
    expect(vi.mocked(updateProfile).mock.calls[0][1]).toEqual({
      effective_date: '2026-01-01',
      annual_salary: '188930.00',
      pay_periods_per_year: 24,
      trad_401k_pct: '0.13',
      roth_401k_pct: '0',
      after_tax_401k_pct: '0.03',
      espp_pct: '0.11',
      withholding_pct: '0.334009167',
      dental_vision_per_check: '12.50',
      hsa_per_check: '100.00',
      hsa_coverage: 'self',
      match_rate_1: '1',
      match_band_1: '6000.00',
      match_rate_2: '0.5',
      match_band_2: '11000.00',
      hsa_employer_annual: '2000.00',
      hsa_employer_per_dependent: '500.00',
      hsa_dependents: 0,
      fed_withholding_pct: null,
      state_withholding_pct: null,
      notes: 'Jan 2026 comp',
    })
  })

  it('treats a blanked optional money box as a real zero', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')

    fireEvent.click(
      screen.getByRole('button', { name: 'Edit the profile effective Jan 1, 2026' }),
    )
    type('HSA', '')
    type('Dental & vision', '')
    type('Roth 401(k) %', '')
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))

    await waitFor(() => expect(vi.mocked(updateProfile)).toHaveBeenCalledTimes(1))
    const body = vi.mocked(updateProfile).mock.calls[0][1]
    // "" would reach the API as Decimal('') and 422 as an opaque parse error; and the box
    // was PREFILLED from the row, so clearing it means zero, not "leave it alone".
    expect(body.hsa_per_check).toBe('0')
    expect(body.dental_vision_per_check).toBe('0')
    expect(body.roth_401k_pct).toBe('0')
  })

  it('deletes a profile instantly without a native confirm', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')

    expect(confirmSpy).not.toHaveBeenCalled()
    fireEvent.click(
      screen.getByRole('button', { name: 'Delete the profile effective Jan 1, 2025' }),
    )
    await waitFor(() => expect(vi.mocked(deleteProfile)).toHaveBeenCalledWith(2))
    await waitFor(() => expect(vi.mocked(fetchProfiles)).toHaveBeenCalledTimes(2))
  })

  it('falls back to the server default when the profile on screen is deleted', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')

    fireEvent.click(screen.getByRole('button', { name: 'Show the breakdown for Jan 1, 2025' }))
    await waitFor(() => expect(vi.mocked(fetchBreakdown)).toHaveBeenCalledTimes(2))

    fireEvent.click(screen.getByRole('tab', { name: 'Profiles' }))
    fireEvent.click(
      screen.getByRole('button', { name: 'Delete the profile effective Jan 1, 2025' }),
    )
    await waitFor(() => expect(vi.mocked(fetchBreakdown)).toHaveBeenCalledTimes(3))
    // Asking for the deleted id again would 404 forever; the selection goes back to
    // "whichever profile is in force".
    expect(vi.mocked(fetchBreakdown).mock.calls[2][0]).toBeUndefined()
  })

  it('requires the three NOT NULL columns before spending a request', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()

    fireEvent.submit(screen.getByRole('button', { name: 'Add profile' }).closest('form')!)

    expect(
      await screen.findByText('Effective date, annual salary and pay periods are required'),
    ).toBeTruthy()
    expect(vi.mocked(createProfile)).not.toHaveBeenCalled()
  })

  it('answers a zero pay-period count in the server’s own sentence', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()

    type('Effective date', '2026-07-01')
    type('Pay periods per year', '0')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))

    // THE divide-by-zero guard, in the server's words — it reads the same on both sides.
    expect(
      await screen.findByText('pay_periods_per_year must be between 1 and 366'),
    ).toBeTruthy()
    expect(vi.mocked(createProfile)).not.toHaveBeenCalled()
  })

  it('bounds a percent in the box’s own vocabulary, not the stored fraction’s', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()

    type('Effective date', '2026-07-01')
    type('Traditional 401(k) %', '110')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))

    // NOT the server's "trad_401k_pct must be between 0 and 1": this box holds 13 for 13%, so the
    // stored fraction's sentence would call a perfectly good 13 out of range and wave a 0.5 (half a
    // percent) through.
    expect(await screen.findByText('Traditional 401(k) % must be between 0 and 100')).toBeTruthy()
    expect(vi.mocked(createProfile)).not.toHaveBeenCalled()

    // The guard is a range, not a suspicion: the whole 100 is a legal deferral.
    type('Traditional 401(k) %', '100')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createProfile).mock.calls[0][0].trad_401k_pct).toBe('1')
  })

  it("holds the ESPP box to the plan's 1–25%, in the server's words (2026-12-06 spec §7)", async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()
    type('Effective date', '2026-07-01')

    // 30 is past the plan's top; 0.5 is half a percent, under its floor.
    for (const typed of ['30', '0.5']) {
      type('ESPP %', typed)
      fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
      expect(
        await screen.findByText('ESPP contributions are 1–25% of eligible pay — or 0 to not participate'),
      ).toBeTruthy()
    }
    expect(vi.mocked(createProfile)).not.toHaveBeenCalled()

    type('ESPP %', '25')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createProfile).mock.calls[0][0].espp_pct).toBe('0.25')
  })

  // The server's reach (lane E2): the range meets a rate that CHANGES. A row stored outside it — an
  // import, a save from before the rule — must stay editable, salary and all. Invented: 0.5%.
  const LEGACY = [{ ...profile2026, espp_pct: '0.005000000' }, profile2025]

  it("keeps a stored rate outside the plan's range editable while it goes back unchanged", async () => {
    vi.mocked(fetchProfiles).mockResolvedValue(LEGACY)
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    fireEvent.click(screen.getByRole('button', { name: 'Edit the profile effective Jan 1, 2026' }))

    type('Annual salary', '120000')
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))
    await waitFor(() => expect(vi.mocked(updateProfile)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updateProfile).mock.calls[0][1].espp_pct).toBe('0.005')
    expect(screen.queryByText('ESPP contributions are 1–25% of eligible pay — or 0 to not participate')).toBeNull()
  })

  it('lets a new profile carry the rate in force on its date, as a raise copies it', async () => {
    vi.mocked(fetchProfiles).mockResolvedValue(LEGACY)
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()

    // The form starts from the latest row, 0.5%: on Jul 1, 2026 that IS the rate in force, so
    // the new profile changes nothing the range could refuse (the server's rule, lane E2).
    type('Effective date', '2026-07-01')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createProfile).mock.calls[0][0].espp_pct).toBe('0.005')
  })

  it('holds a CHANGED rate to the range on an edit and on a new profile', async () => {
    vi.mocked(fetchProfiles).mockResolvedValue(LEGACY)
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()

    // Dated Jun 1, 2025 the same 0.5% is a change: the profile in force then deducts 15%.
    type('Effective date', '2025-06-01')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    expect(
      await screen.findByText('ESPP contributions are 1–25% of eligible pay — or 0 to not participate'),
    ).toBeTruthy()
    expect(vi.mocked(createProfile)).not.toHaveBeenCalled()

    // The rows sit behind the open dialog: put the new profile away first, then edit.
    fireEvent.click(screen.getByRole('button', { name: 'Close the new profile form' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit the profile effective Jan 1, 2026' }))
    type('ESPP %', '0.75')
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))
    expect(
      await screen.findByText('ESPP contributions are 1–25% of eligible pay — or 0 to not participate'),
    ).toBeTruthy()
    expect(vi.mocked(updateProfile)).not.toHaveBeenCalled()
  })

  it('says when an ESPP rate can change, under the box and outside its label', async () => {
    renderPage('/paycheck?section=profiles')
    const box = await screen.findByLabelText('ESPP %')
    await openNewProfile()
    const note = screen.getByText(
      'Raise your rate in open enrollment for the next period; outside it you may lower it once per period. A change never moves your subscription price.',
    )
    // Under its box, in the grammar's note (2026-12-08 manage tabs redesign spec §1.3): the box's
    // field and its note share one grid cell, so the note never lifts a neighbour's box.
    expect(note.classList.contains('form-field-note')).toBe(true)
    expect(box.closest('div.form-field')).not.toBeNull()
    expect(note.closest('div.form-field')).toBe(box.closest('div.form-field'))
    // Outside the label: a label's text is the box's accessible name.
    expect(note.closest('label')).toBeNull()
  })

  it('refuses exponent notation in a percent box, client-side', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()

    type('Effective date', '2026-07-01')
    type('Traditional 401(k) %', '1e-3')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))

    // NOT a case the server rescues: shiftPoint hands "1e-3" back untouched, Decimal reads
    // it as a perfectly legal 0.001, and a box that said a thousandth of a percent would be
    // stored as a tenth of one. No request may leave with it.
    expect(await screen.findByText('Traditional 401(k) % must be a number')).toBeTruthy()
    expect(vi.mocked(createProfile)).not.toHaveBeenCalled()

    // ...and the plain decimal that follows is converted, not refused.
    type('Traditional 401(k) %', '0.001')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createProfile).mock.calls[0][0].trad_401k_pct).toBe('0.00001')
  })

  it('canonicalizes a grouped salary at the wire boundary, with no blur', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()

    type('Effective date', '2026-07-01')
    type('Annual salary', '$150,000')
    type('Traditional 401(k) %', '13')
    // Typed and clicked, never blurred — a mouse user who fills the form and presses Add
    // produces exactly this sequence, so the payload BELT in submit(), not AmountInput's
    // blur commit, is what keeps "$150,000" out of a Decimal column. The percent travels
    // the same belt and is still SHIFTED, never divided.
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))

    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    const body = vi.mocked(createProfile).mock.calls[0][0]
    expect(body.annual_salary).toBe('150000')
    expect(body.trad_401k_pct).toBe('0.13')
  })

  it('refuses an =-expression in a percent box, which the box itself will not evaluate', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()

    type('Effective date', '2026-07-01')
    type('Traditional 401(k) %', '=13')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))

    // THE consistency rule: these boxes render kind="percent", which refuses a leading "="
    // outright — the evaluator quantizes to 2dp, and these columns are 9dp fractions, so
    // "=1/8" would store 0.0013 where an eighth of a percent (0.00125) was meant. A gate
    // left on the money default would green-light text the cell itself marks invalid, and
    // the belt beside it would then evaluate it. Both sides pass { expressions: false }.
    expect(await screen.findByText('Traditional 401(k) % must be a number')).toBeTruthy()
    expect(vi.mocked(createProfile)).not.toHaveBeenCalled()
  })

  it('reseeds the form from the row that is newest AFTER the save', async () => {
    // The latest profile's date moves BACKWARD, behind the 2025 row. The echo is no longer
    // the newest thing in the table, so the next new profile must copy the 2025 row —
    // seeding from the echo would carry a salary that is no longer the current one.
    vi.mocked(updateProfile).mockResolvedValue({ ...profile2026, effective_date: '2024-06-01' })
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')

    fireEvent.click(
      screen.getByRole('button', { name: 'Edit the profile effective Jan 1, 2026' }),
    )
    type('Effective date', '2024-06-01')
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))

    await waitFor(() => expect(vi.mocked(updateProfile)).toHaveBeenCalledTimes(1))
    // The 2025 row's numbers, in the new-profile form: salary, and its own 10% traditional
    // — blurred, so each box shows its formatted echo (display rule §3.3).
    await waitFor(() => expect(field('Annual salary').value).toBe('$162,000.00'))
    await openNewProfile()
    expect(field('Traditional 401(k) %').value).toBe('10%')
    expect(field('ESPP %').value).toBe('15%')
    // The two things a new profile never inherits.
    expect(field('Effective date').value).toBe('')
    expect(field('Notes').value).toBe('')
    expect(screen.getByRole('button', { name: 'Add profile' })).toBeTruthy()
  })

  it('closes the dialog after an add, and opens the next one reseeded with the caret on the date', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()

    type('Effective date', '2026-07-01')
    type('Notes', 'July raise')
    // A real click on Add moves the caret there first.
    const add = screen.getByRole('button', { name: 'Add profile' })
    add.focus()
    fireEvent.click(add)

    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    // An add's save closes the dialog (2026-12-09 dialog surfaces spec D15). The reload here answers
    // the very list it had, so there is no new row to land on: the caret goes back to the slot that
    // opened the dialog — never to <body>, never left on the parked form's Add.
    await waitFor(() => expect(profileDialog()).toBeNull())
    expect(profileForm().hidden).toBe(true)
    expect(document.activeElement).toBe(newProfileSlot())
    // The reseed and the focus are still ONE ritual (spec §5.1): the carry-forward form refilled from
    // the newest row — clean, so the slot names no draft — and the next "+ New profile" puts the caret
    // on the one box a new profile never inherits, so the next comp change is typed, not clicked into.
    expect(newProfileSlot().textContent).toBe('+ New profile')
    await openNewProfile()
    expect(document.activeElement).toBe(field('Effective date'))
    expect(field('Effective date').value).toBe('')
    expect(field('Notes').value).toBe('')
  })

  it('renders a 409 verbatim and keeps the typed row', async () => {
    vi.mocked(createProfile).mockRejectedValue(
      new ApiError('a paycheck profile for 2026-07-01 already exists', 409),
    )
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()

    type('Effective date', '2026-07-01')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))

    expect(
      await screen.findByText('a paycheck profile for 2026-07-01 already exists'),
    ).toBeTruthy()
    expect(field('Effective date').value).toBe('2026-07-01')
    expect(vi.mocked(fetchProfiles)).toHaveBeenCalledTimes(1)
  })

  it('renders a 422 verbatim', async () => {
    vi.mocked(createProfile).mockRejectedValue(
      new ApiError('annual_salary must be positive', 422),
    )
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()

    type('Effective date', '2026-07-01')
    type('Annual salary', '0.001')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))

    expect(await screen.findByText('annual_salary must be positive')).toBeTruthy()
  })

  it('carries the HSA coverage tier on a save and shows it in the history', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()

    // Carried forward from the latest row like every other box (the comp-change ritual) —
    // the tier changes when the plan does, not when the salary does.
    expect(field('HSA coverage').value).toBe('self')

    type('Effective date', '2026-07-01')
    fireEvent.change(field('HSA coverage'), { target: { value: 'family' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))

    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    // The stored tier decides WHICH HSA cap applies to this person (spec §4.5), so it
    // travels on the same full-profile body every other column does.
    expect(vi.mocked(createProfile).mock.calls[0][0].hsa_coverage).toBe('family')

    // ...and it is a column of the history, in the plan's words rather than the column's.
    const row = screen
      .getByRole('button', { name: 'Show the breakdown for Jan 1, 2025' })
      .closest('tr')
    expect(row?.textContent).toContain('Self only')
  })

  it('carries the match policy forward into the next profile, in the box’s own words', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()
    // The stored fraction is 1.000000000; the box holds a percent, like every other rate.
    expect(field('First match rate %').value).toBe('100%')
    expect(field('First match band').value).toBe('$6,000.00')
    expect(field('Second match rate %').value).toBe('50%')
    expect(field('Second match band').value).toBe('$11,000.00')
    expect(screen.getByText('100% of the first $6,000.00, then 50% of the next $11,000.00')).toBeTruthy()
  })

  it('says a household with no policy has no match, rather than printing zeros', async () => {
    vi.mocked(fetchProfiles).mockResolvedValue([
      { ...profile2026, match_rate_1: '0.000000000', match_band_1: '0.00', match_rate_2: '0.000000000', match_band_2: '0.00' },
    ])
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()
    expect(await screen.findByText('No employer match entered.')).toBeTruthy()
  })

  it('reads a band box the way SUBMIT will, and never prints a $NaN', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()
    // A money box evaluates "=" arithmetic, so the sentence has to parse with the same
    // options the wire body does — otherwise it describes a figure that is not the one
    // being saved.
    type('First match band', '=5000+1000')
    expect(screen.getByText('100% of the first $6,000.00, then 50% of the next $11,000.00')).toBeTruthy()
    // Half-typed: nothing evaluates, so the text travels verbatim and Number() gives NaN.
    // That is a zero for the purpose of this sentence — "$NaN" is not a thing to show anyone.
    type('First match band', '=5000+')
    expect(screen.queryByText(/NaN/)).toBeNull()
    expect(screen.getByText('100% of the first $0.00, then 50% of the next $11,000.00')).toBeTruthy()
    // One band only is a FRAGMENT, so it carries no full stop; "No employer match entered."
    // is the one whole sentence here and the only one that keeps its period.
    type('First match band', '6000')
    type('Second match band', '0')
    expect(screen.getByText('100% of the first $6,000.00')).toBeTruthy()
  })

  it('posts the match rates as fractions and the bands as money', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()
    type('Effective date', '2026-07-01')
    type('First match rate %', '75')
    type('Second match band', '9000')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    const body = vi.mocked(createProfile).mock.calls[0][0]
    expect(body.match_rate_1).toBe('0.75')
    expect(body.match_band_1).toBe('6000.00')
    expect(body.match_rate_2).toBe('0.5')
    expect(body.match_band_2).toBe('9000')
  })

  it('carries the employer HSA policy forward into the next profile', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()
    expect(field('Employer HSA per year').value).toBe('$2,000.00')
    expect(field('Per additional covered individual').value).toBe('$500.00')
    // A count, not money: the box shows what was stored, unformatted.
    expect(field('Additional individuals covered').value).toBe('0')
    // Nobody else is covered, so the per-head clause is not a sentence to print.
    expect(screen.getByText('$2,000.00 a year for your coverage')).toBeTruthy()
    // The count only pays out under family coverage, and the box says so.
    expect(screen.getByText('Counts only with family coverage.')).toBeTruthy()
  })

  it('prints the per-head clause only when it is worth something', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()
    fireEvent.change(field('HSA coverage'), { target: { value: 'family' } })
    type('Additional individuals covered', '2')
    expect(
      screen.getByText(
        '$2,000.00 a year for your coverage, plus $500.00 for each of 2 additional individuals',
      ),
    ).toBeTruthy()
    // A per-head amount of zero pays nothing for those two, so the clause goes.
    type('Per additional covered individual', '0')
    expect(screen.getByText('$2,000.00 a year for your coverage')).toBeTruthy()
  })

  it('drops the per-head clause under self-only coverage, whatever the count says', async () => {
    // 2026-09-09 audit item 29: the sentence promised "$500.00 for each of 2 additional
    // individuals" while `limit_check.employer_hsa` pays the per-head term under FAMILY
    // coverage and nowhere else — the stored count is ignored the moment the tier drops.
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()
    expect(field('HSA coverage').value).toBe('self')
    type('Additional individuals covered', '2')
    expect(screen.getByText('$2,000.00 a year for your coverage')).toBeTruthy()
    // Family pays for them, and the sentence says so...
    fireEvent.change(field('HSA coverage'), { target: { value: 'family' } })
    expect(
      screen.getByText(
        '$2,000.00 a year for your coverage, plus $500.00 for each of 2 additional individuals',
      ),
    ).toBeTruthy()
    // ...and no HDHP at all is no deposit AND no account: neither term arrives, so the
    // sentence names the tier rather than promising the employee's own line.
    fireEvent.change(field('HSA coverage'), { target: { value: 'none' } })
    expect(
      screen.getByText('No employer HSA contribution applies without HSA coverage.'),
    ).toBeTruthy()
  })

  it('says a household with no employer HSA deposit has none, rather than printing zeros', async () => {
    vi.mocked(fetchProfiles).mockResolvedValue([
      { ...profile2026, hsa_employer_annual: '0.00', hsa_employer_per_dependent: '0.00' },
    ])
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()
    expect(await screen.findByText('No employer HSA contribution entered.')).toBeTruthy()
  })

  it('posts the employer HSA deposit as money and the covered count as a whole number', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()
    type('Effective date', '2026-07-01')
    fireEvent.change(field('HSA coverage'), { target: { value: 'family' } })
    type('Employer HSA per year', '2400')
    type('Additional individuals covered', '2')
    // The sentence reads back what is in the boxes, before the submit reseeds the form.
    expect(
      screen.getByText(
        '$2,400.00 a year for your coverage, plus $500.00 for each of 2 additional individuals',
      ),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    const body = vi.mocked(createProfile).mock.calls[0][0]
    expect(body.hsa_employer_annual).toBe('2400')
    expect(body.hsa_employer_per_dependent).toBe('500.00') // untouched, carried forward
    // A count, not a money string: the wire wants the int the column stores.
    expect(body.hsa_dependents).toBe(2)
  })

  it('leaves an unentered withholding split blank and posts it as null, never a zero rate', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()
    expect(field('Federal withholding %').value).toBe('')
    expect(field('State withholding %').value).toBe('')
    // The paystub hint is what says why the two boxes are there at all.
    expect(
      screen.getByText(
        "From a paystub: federal (or state) withheld ÷ taxable wages. Optional — splits the Taxes page's balance by jurisdiction.",
      ),
    ).toBeTruthy()
    type('Effective date', '2026-07-01')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    const body = vi.mocked(createProfile).mock.calls[0][0]
    // NULL, not '0': a blank box is "no figure from a paystub", and a 0% federal rate is
    // a claim nobody made.
    expect(body.fed_withholding_pct).toBeNull()
    expect(body.state_withholding_pct).toBeNull()
  })

  it('carries an entered withholding split forward and posts it as fractions', async () => {
    vi.mocked(fetchProfiles).mockResolvedValue([
      { ...profile2026, fed_withholding_pct: '0.220000000', state_withholding_pct: '0.080000000' },
    ])
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()
    // Percent form in the box, fraction on the wire — the five pcts' own rule.
    expect(field('Federal withholding %').value).toBe('22%')
    expect(field('State withholding %').value).toBe('8%')
    type('Effective date', '2026-07-01')
    type('Federal withholding %', '24')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    const body = vi.mocked(createProfile).mock.calls[0][0]
    expect(body.fed_withholding_pct).toBe('0.24')
    expect(body.state_withholding_pct).toBe('0.08') // untouched, carried forward
  })

  it('shows the stored withholding split in the history table', async () => {
    vi.mocked(fetchProfiles).mockResolvedValue([
      { ...profile2026, fed_withholding_pct: '0.220000000', state_withholding_pct: '0.080000000' },
      profile2025,
    ])
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    const rows = screen.getAllByRole('row')
    const split = rows.find((row) => row.textContent?.includes('22.0%'))
    expect(split).toBeTruthy()
    expect(split?.textContent).toContain('8.0%')
    // The row that never split reads as an em dash — a "0%" would be a rate nobody entered.
    const bare = rows.find((row) => row.textContent?.includes('2025 comp'))
    expect(bare?.textContent).toContain('—')
  })

  it('refuses a withholding split outside 0–100', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()
    type('Effective date', '2026-07-01')
    // The BOX's vocabulary (percents), not the column's [0, 1] fraction.
    type('Federal withholding %', '120')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    expect(await screen.findByText('Federal withholding % must be between 0 and 100')).toBeTruthy()
    expect(vi.mocked(createProfile)).not.toHaveBeenCalled()
  })

  it('refuses a covered count that is not a whole number in range', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()
    type('Effective date', '2026-07-01')
    // 25 is a typo, not a household: the box says so in its own vocabulary rather than
    // quoting the column's `hsa_dependents`.
    type('Additional individuals covered', '25')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    expect(
      await screen.findByText('Additional individuals covered must be a whole number between 0 and 20'),
    ).toBeTruthy()
    expect(vi.mocked(createProfile)).not.toHaveBeenCalled()
    type('Additional individuals covered', '1.5')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    expect(
      await screen.findByText('Additional individuals covered must be a whole number between 0 and 20'),
    ).toBeTruthy()
    expect(vi.mocked(createProfile)).not.toHaveBeenCalled()
  })

  it('bounds a match rate at a full doubling, in the box’s vocabulary', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()
    type('Effective date', '2026-07-01')
    // The server's fence is the stored fraction's [0, 2]; this box says percents, so its
    // sentence says 200 — quoting the column's would call a legal 100 out of range.
    type('First match rate %', '250')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    expect(await screen.findByText('First match rate % must be between 0 and 200')).toBeTruthy()
    expect(vi.mocked(createProfile)).not.toHaveBeenCalled()
    type('First match rate %', '100')
    type('First match band', '-5')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    expect(await screen.findByText('First match band must be >= 0')).toBeTruthy()
    expect(vi.mocked(createProfile)).not.toHaveBeenCalled()
  })

  it('folds the optional withholding split behind a disclosure, after the employer policies', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()

    // 2026-09-13 polish spec §11 / audit W8: the optional, usually-blank policy no longer sits
    // between the pay figures and the deductions.
    const details = screen.getByText('Withholding split (optional)').closest('details') as HTMLDetailsElement
    expect(details.classList.contains('disclosure')).toBe(true)
    // Blank for this household, so it starts shut — the boxes are still reachable by label.
    expect(details.open).toBe(false)
    expect(details.contains(field('Federal withholding %'))).toBe(true)
    // Order: match, employer HSA, then the split.
    expectInDocumentOrder(
      screen.getByText('Employer 401(k) match'),
      screen.getByText('Employer HSA contribution'),
      details,
    )
    // The intro is two sentences; the percent/fraction rule moved into the heading's hint.
    expect(screen.getByText(/One row per comp change, newest first\./).textContent).not.toContain('Percentages')
  })

  it('opens the split disclosure when the row it seeds from stores a split', async () => {
    vi.mocked(fetchProfiles).mockResolvedValue([
      { ...profile2026, fed_withholding_pct: '0.180000000', state_withholding_pct: '0.060000000' },
      profile2025,
    ])
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()
    // The carry-forward form copies the latest row's split, so the disclosure opens with it.
    const details = screen.getByText('Withholding split (optional)').closest('details') as HTMLDetailsElement
    expect(details.open).toBe(true)
    expect(field('Federal withholding %').value).toBe('18%')
  })

  it('pins the identity column and the row actions of the history scroller (spec §7)', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    const table = document.querySelector('.paycheck-scroll .data-table') as HTMLTableElement
    expect(table.querySelector('thead th.col-identity')?.textContent).toBe('Effective')
    const row = screen.getByRole('button', { name: 'Show the breakdown for Jan 1, 2026' }).closest('tr') as HTMLTableRowElement
    expect(row.querySelector('td.col-identity')).toBeTruthy()
    expect(row.querySelector('td.row-actions')).toBeTruthy()
  })
})

// The list first, the form on demand — in a dialog now (2026-12-09 dialog surfaces spec §4 row #10, as
// amended by §10): the history, then "+ New profile", which opens the form in a large dialog; an Edit and
// an Apply open the same form there. Closed, the form waits in the provider's hidden holder, never
// unmounted (keepMounted): its own `hidden` set, its draft, ids and listeners where the page keeps them.
describe('PaycheckPage — the profile form in a dialog (2026-12-09 dialog surfaces spec §4 row #10)', () => {
  const slotRow = () => screen.getByRole('button', { name: /^\+ New profile/, hidden: true }).parentElement!
  /** The open dialog's own × — the provider names it "Close"; the form's foot Close is "Close the new profile form". */
  const dialogX = () => within(profileDialog()!).getByRole('button', { name: 'Close' })
  /** The dialog header's muted line under its title: the inset head's mode words, moved. */
  const subtitleOf = (dialog: HTMLElement) => dialog.querySelector('.dialog-subtitle')?.textContent ?? null
  /** Closed, the form is parked in the provider's hidden holder — out of the card, still in the document. */
  const parked = () => profileForm().closest('.dialog-holder') !== null

  // One-off answers outlive a test that never used them: the file's afterEach (vi.clearAllMocks)
  // keeps the Once queues, so a test that fails early hands them to the next test's calls. These
  // tests queue them on fetchProfiles and createProfile. Drop both queues, and give each mock back
  // the default the file's beforeEach installs, so a call still in flight gets a promise.
  afterEach(() => {
    vi.mocked(fetchProfiles).mockReset().mockResolvedValue(PROFILES)
    vi.mocked(createProfile).mockReset().mockResolvedValue(profile2026)
  })

  it('lists the history first, then "+ New profile", with the form closed in the dialog holder', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    expect(profileDialog()).toBeNull()
    expect(profileForm().hidden).toBe(true)
    expect(parked()).toBe(true)
    expect(profileForm().closest('section.card')).toBeNull()
    expect(slotRow().hidden).toBe(false)
    expect(newProfileSlot().textContent).toBe('+ New profile')
    // A dialog's trigger says so (spec §3.3).
    expect(newProfileSlot().getAttribute('aria-haspopup')).toBe('dialog')
    // Closed, the form's own buttons are out of the accessibility tree.
    expect(screen.queryByRole('button', { name: 'Add profile' })).toBeNull()
    const rules = screen.getByText(/One row per comp change, newest first\./)
    expectInDocumentOrder(rules, document.querySelector('.paycheck-scroll')!, newProfileSlot())
    // The rules line is the card's, over the history, and stays on the page.
    expect(rules.closest('section.card')).toBe(newProfileSlot().closest('section.card'))
  })

  // The count PaycheckPage.css's scroll rule and the scroller's note give, read off the table itself.
  it('draws the history in fifteen columns, eleven of them numeric', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    const table = document.querySelector('.paycheck-scroll table')!
    expect(table.querySelectorAll('thead th')).toHaveLength(15)
    expect(table.querySelectorAll('thead th.num')).toHaveLength(11)
  })

  it('opens "New profile" in a large dialog from the slot, the caret on the effective date', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    const form = profileForm()
    fireEvent.click(newProfileSlot())
    const dialog = screen.getByRole('dialog', { name: 'New profile' })
    expect(dialog.classList.contains('dialog-l')).toBe(true)
    // The inset head's mode words are the dialog's subtitle; the head itself is not drawn (spec §10).
    expect(subtitleOf(dialog)).toBe('starts as a copy of the latest profile')
    expect(form.querySelector('.form-inset-head')).toBeNull()
    // The very form the page held closed, shown in the dialog body: moved, never remounted.
    expect(profileForm()).toBe(form)
    expect(dialog.querySelector('.dialog-body')?.contains(form)).toBe(true)
    expect(form.hidden).toBe(false)
    // The slot stays where it was, behind the scrim: the caret comes back to it.
    expect(slotRow().hidden).toBe(false)
    expect(newProfileSlot().closest('[inert]')).not.toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(field('Effective date')))
    expect(screen.getByRole('button', { name: 'Add profile' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Close the new profile form' })).toBeTruthy()
  })

  it('closes on Close with the draft kept, the caret on the slot that now says so', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    await openNewProfile()
    type('Notes', 'Half-typed raise')
    fireEvent.click(screen.getByRole('button', { name: 'Close the new profile form' }))
    expect(profileDialog()).toBeNull()
    expect(profileForm().hidden).toBe(true)
    expect(parked()).toBe(true)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '+ New profile · draft kept' }))
    await openNewProfile()
    expect(field('Notes').value).toBe('Half-typed raise')
  })

  it('closes on Escape and on × in add mode, the way Close does', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    await openNewProfile()
    fireEvent.keyDown(field('Effective date'), { key: 'Escape' })
    expect(profileDialog()).toBeNull()
    expect(profileForm().hidden).toBe(true)
    expect(document.activeElement).toBe(newProfileSlot())
    await openNewProfile()
    fireEvent.click(dialogX())
    expect(profileDialog()).toBeNull()
    expect(profileForm().hidden).toBe(true)
    expect(document.activeElement).toBe(newProfileSlot())
  })

  // A press outside closes a form as Escape does (2026-12-09 dialog polish D33, replacing D6). An add keeps
  // its draft, so a half-typed profile is still never lost to a stray click, and nothing asks.
  it('closes on a press on the backdrop, the way Close does, the draft kept', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    await openNewProfile()
    type('Notes', 'Half-typed raise')
    const backdrop = document.querySelector('.dialog-backdrop')!
    fireEvent.pointerDown(backdrop)
    fireEvent.click(backdrop)
    expect(profileDialog()).toBeNull()
    expect(profileForm().hidden).toBe(true)
    expect(document.activeElement).toBe(newProfileSlot())
    expect(newProfileSlot().textContent).toBe('+ New profile · draft kept')
    expect(field('Notes').value).toBe('Half-typed raise')
  })

  it('holds Close, × and Escape while the new profile saves, then lets go once it has saved', async () => {
    // A create held open: the save is in flight until the test lets it land. The echo is a copy of
    // profile2026 under a new id and the typed date (use the file's own create mock and types).
    let land: (echo: typeof profile2026) => void = () => {}
    vi.mocked(createProfile).mockImplementationOnce(() => new Promise((resolve) => { land = resolve }))
    renderPage('/paycheck?section=profiles')
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    await openNewProfile()
    type('Effective date', '2026-07-01')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    // Quiet the house way (aria-disabled, the press swallowed), so the save's status is never put
    // away unseen: the foot's Close, the header's ×, and Escape.
    const close = () => screen.getByRole('button', { name: 'Close the new profile form' })
    expect(close().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(close())
    expect(dialogX().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(dialogX())
    fireEvent.keyDown(field('Effective date'), { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: 'New profile' })).toBeTruthy()
    expect(profileForm().hidden).toBe(false)
    // Saved, the add closes the dialog by itself (spec D15).
    await act(async () => { land({ ...profile2026, id: 99, effective_date: '2026-07-01' }) })
    await waitFor(() => expect(profileDialog()).toBeNull())
    expect(profileForm().hidden).toBe(true)
  })

  it('opens "Edit profile" for an Edit, the row’s date under its title and no Close; Cancel closes it', async () => {
    renderPage('/paycheck?section=profiles')
    const edit = await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2025' })
    expect(edit.getAttribute('aria-haspopup')).toBe('dialog')
    fireEvent.click(edit)
    const dialog = screen.getByRole('dialog', { name: 'Edit profile' })
    expect(dialog.classList.contains('dialog-l')).toBe(true)
    expect(subtitleOf(dialog)).toBe('effective Jan 1, 2025')
    expect(profileForm().hidden).toBe(false)
    await waitFor(() => expect(document.activeElement).toBe(field('Effective date')))
    expect(screen.queryByRole('button', { name: 'Close the new profile form' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the profile edit' }))
    expect(profileDialog()).toBeNull()
    expect(profileForm().hidden).toBe(true)
    expect(slotRow().hidden).toBe(false)
    expect(document.activeElement).toBe(edit)
  })

  it('cancels an edit on × once Discard answers, the caret back on its row and the typing dropped (D35)', async () => {
    renderPage('/paycheck?section=profiles')
    const edit = await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2025' })
    fireEvent.click(edit)
    type('Notes', 'Not kept')
    fireEvent.click(dialogX())
    // The typing is unsaved: × asks first (2026-12-09 dialog polish D35).
    expect(screen.getByRole('alertdialog', { name: 'Discard your changes?' })).toBeTruthy()
    expect(profileDialog()).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await act(async () => {})
    expect(profileDialog()).toBeNull()
    expect(edit.closest('tr')?.hasAttribute('aria-current')).toBe(false)
    expect(document.activeElement).toBe(edit)
    expect(updateProfile).not.toHaveBeenCalled()
  })

  // Batch 2 let an Edit begin with the add form open under the history. Under the add dialog the rows
  // sit behind its scrim, so an Edit begins with the form put away — and an edit's end closes the dialog
  // (useFormDialog) rather than going back to add mode. What stays: the one form doubles as both
  // (EsppPage's idiom), and once an edit ends the next "+ New profile" is a fresh copy of the newest row.
  it('ends an edit with the dialog closed, a fresh copy of the newest row behind "+ New profile"', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    await openNewProfile()
    type('Notes', 'Half-typed raise')
    const edit = screen.getByRole('button', { name: 'Edit the profile effective Jan 1, 2025' })
    expect(edit.closest('[inert]')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close the new profile form' }))
    fireEvent.click(edit)
    await waitFor(() => expect(document.activeElement).toBe(field('Effective date')))
    // The edit's own Escape-cancel: the caret goes back to the row, and the dialog closes with the edit.
    fireEvent.keyDown(field('Effective date'), { key: 'Escape' })
    expect(document.activeElement).toBe(edit)
    expect(profileDialog()).toBeNull()
    await openNewProfile()
    expect(subtitleOf(screen.getByRole('dialog', { name: 'New profile' }))).toBe('starts as a copy of the latest profile')
    expect(field('Notes').value).toBe('')
    expect(field('Annual salary').value).toBe('$188,930.00')
    expect(screen.getByRole('button', { name: 'Add profile' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Close the new profile form' })).toBeTruthy()
  })

  // AmountInput's own Escape (a spreadsheet cell's): the first one undoes the cell's typing and is
  // consumed, so it never reaches the dialog; one on an untouched cell belongs to the dialog.
  it('lets a box’s own Escape undo its typing first; the next Escape cancels the edit', async () => {
    renderPage('/paycheck?section=profiles')
    const edit = await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    fireEvent.click(edit)
    const salary = field('Annual salary')
    salary.focus()
    type('Annual salary', '190000')
    fireEvent.keyDown(salary, { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: 'Edit profile' })).toBeTruthy()
    expect(salary.value).toBe('188930.00')
    fireEvent.keyDown(salary, { key: 'Escape' })
    expect(profileDialog()).toBeNull()
    expect(document.activeElement).toBe(edit)
  })

  // Focus never falls with the dialog (spec §1.2, §10.1): a save ends the edit and closes the dialog,
  // and the caret is never on <body> — not before the reload lands, not after it.
  it('never leaves the caret on <body> when an edit is saved: the dialog closes, the row’s Edit keeps it', async () => {
    renderPage('/paycheck?section=profiles')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' }))
    type('Notes', 'A note edited in place')
    const save = screen.getByRole('button', { name: 'Save profile' })
    save.focus()
    fireEvent.click(save)
    await waitFor(() => expect(profileDialog()).toBeNull())
    expect(profileForm().hidden).toBe(true)
    expect(document.activeElement).not.toBe(document.body)
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })),
    )
    expect(profileForm().hidden).toBe(true)
  })

  // Review decision I6 / D16: a save hands the caret on from the box that holds it. The save blurs that
  // box itself, at once, whatever takes the caret next, so an AmountInput commits its typed text on blur
  // into the form it was typed in, before the reseed.
  it('blurs the box holding the caret as an add saves, so the next form is the clean reseed (D16)', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    await openNewProfile()
    type('Effective date', '2026-07-01')
    const salary = field('Annual salary')
    salary.focus()
    type('Annual salary', '$190,000')
    const takenBy: (EventTarget | null)[] = []
    salary.addEventListener('blur', (event) => takenBy.push((event as FocusEvent).relatedTarget))
    // Enter's implicit submit: the caret is still in the box when the save answers.
    fireEvent.submit(profileForm())
    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createProfile).mock.calls[0][0].annual_salary).toBe('190000')
    await waitFor(() => expect(profileDialog()).toBeNull())
    // Blurred by the save itself — no element took the caret from it — and once. This is the check that
    // pins the save's own blur (blurActiveInside): without it the add's focus on the date would still take
    // the caret from the box before the reseed, and every other check here passes either way.
    expect(takenBy).toEqual([null])
    // The typed text went into the old form, not the reseed: the next form is a clean copy of the
    // newest row (and the add could close: a stale box would have read dirty, and its status never saved).
    expect(newProfileSlot().textContent).toBe('+ New profile')
    await openNewProfile()
    expect(field('Annual salary').value).toBe('$188,930.00')
  })

  // The outcome D16 is for, on an edit. Under the dialog the row's focusRow blurs the box as well, so it is
  // the add test's `takenBy` check above that pins the save's own blur.
  it('commits a box’s typed text into the edit it belongs to, never into the form that follows (D16)', async () => {
    renderPage('/paycheck?section=profiles')
    const edit = await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    fireEvent.click(edit)
    const salary = field('Annual salary')
    salary.focus()
    type('Annual salary', '$190,000')
    fireEvent.submit(profileForm())
    await waitFor(() => expect(vi.mocked(updateProfile)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updateProfile).mock.calls[0][1].annual_salary).toBe('190000')
    await waitFor(() => expect(document.activeElement).toBe(edit))
    expect(profileDialog()).toBeNull()
    expect(newProfileSlot().textContent).toBe('+ New profile')
    await openNewProfile()
    expect(field('Annual salary').value).toBe('$188,930.00')
  })

  it('hands the caret to the slot on Cancel when the row being edited has left the list', async () => {
    // Batch 2 deleted a row while the edit was open; under the dialog the rows are out of reach, so the
    // edited row leaves through the one reload that still runs there: the Undo of an earlier delete,
    // pressed in its toast (toasts stand over the dialog). That reload answers without the 2026 row
    // (gone elsewhere), so Cancel's own fallback is the form's submit — parked as the dialog closes.
    // The dialog hands the caret to the slot instead, never <body>.
    const other = { ...profile2025, id: 9, effective_date: '2024-01-01', notes: null }
    vi.mocked(fetchProfiles)
      .mockResolvedValueOnce(PROFILES) // the mount
      .mockResolvedValueOnce([profile2026]) // the delete's reload
      .mockResolvedValueOnce([other]) // the Undo's reload
    renderPage('/paycheck?section=profiles', { toasts: true })
    fireEvent.click(await screen.findByRole('button', { name: 'Delete the profile effective Jan 1, 2025' }))
    await screen.findByText('Deleted the profile effective Jan 1, 2025')
    fireEvent.click(screen.getByRole('button', { name: 'Edit the profile effective Jan 1, 2026' }))
    expect(screen.getByRole('dialog', { name: 'Edit profile' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await screen.findByText('Restored the profile effective Jan 1, 2025')
    expect(screen.queryByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the profile edit' }))
    expect(profileDialog()).toBeNull()
    expect(profileForm().hidden).toBe(true)
    expect(document.activeElement).toBe(newProfileSlot())
  })

  // Spec D10: a person with no profile no longer gets the form opened by itself.
  it('leaves the form closed for a person with no profile, the slot under the empty history; the first add lands', async () => {
    vi.mocked(fetchProfiles).mockResolvedValueOnce([]).mockResolvedValueOnce([profile2026])
    vi.mocked(fetchBreakdown).mockRejectedValue(new ApiError('no paycheck profiles', 404))
    renderPage('/paycheck?section=profiles')
    const slot = await screen.findByRole('button', { name: '+ New profile' })
    expect(profileDialog()).toBeNull()
    expect(profileForm().hidden).toBe(true)
    expect(document.querySelector('.paycheck-scroll table')).toBeNull()
    expectInDocumentOrder(screen.getByText(/One row per comp change, newest first\./), slot)
    fireEvent.click(slot)
    const dialog = screen.getByRole('dialog', { name: 'New profile' })
    // Nothing to copy from, so no source is named; with no history to go back to, Close is still offered.
    expect(subtitleOf(dialog)).toBeNull()
    expect(screen.getByRole('button', { name: 'Close the new profile form' })).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(field('Effective date')))
    type('Effective date', '2026-01-01')
    type('Annual salary', '150000')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    // The first row ends the empty state: the add closes the dialog and lands on the new row.
    const edit = await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    await waitFor(() => expect(document.activeElement).toBe(edit))
    expect(edit.closest('tr')?.hasAttribute('data-flash')).toBe(true)
    expect(profileDialog()).toBeNull()
  })

  // Spec D24: the Summary's "Add a profile" is an explicit request to add one, so D10's "nothing opens
  // by itself" is not about it. It ends as it did inline — the form in front of the reader — the way an
  // Apply does: the Profiles tab, the New profile dialog open over it, with the plain new-profile form.
  it('opens "New profile" over Profiles from the Summary’s "Add a profile", the caret in its first box (D24)', async () => {
    vi.mocked(fetchProfiles).mockResolvedValue([])
    vi.mocked(fetchBreakdown).mockRejectedValue(new ApiError('no paycheck profiles', 404))
    renderPage('/paycheck')
    const add = await screen.findByRole('button', { name: 'Add a profile' })
    expect(add.getAttribute('aria-haspopup')).toBe('dialog')
    expect(profileDialog()).toBeNull()
    const watch = watchProfilesTabAsTheDateFocuses()
    let dialog: HTMLElement
    try {
      fireEvent.click(add)
      dialog = await screen.findByRole('dialog', { name: 'New profile' })
    } finally {
      watch.restore()
    }
    expect(watch.showing).toEqual([true])
    expect(dialog.classList.contains('dialog-l')).toBe(true)
    expect(screen.getByRole('tab', { name: 'Profiles' }).getAttribute('aria-selected')).toBe('true')
    expect(dialog.contains(profileForm())).toBe(true)
    expect(profileForm().hidden).toBe(false)
    // The plain new-profile form: nothing to copy and nothing applied, so no source is named.
    expect(subtitleOf(dialog)).toBeNull()
    expect(field('Annual salary').value).toBe('')
    expect(field('Pay periods per year').value).toBe('24')
    // The caret where "+ New profile" puts it: the date, the form's first box.
    expect(profileForm().querySelector('input, select, textarea')).toBe(field('Effective date'))
    await waitFor(() => expect(document.activeElement).toBe(field('Effective date')))
    // The Summary's button is off screen behind the dialog now: Escape (as Close and × do) hands the
    // caret to the slot under the empty history, D10's landing.
    fireEvent.keyDown(field('Effective date'), { key: 'Escape' })
    expect(profileDialog()).toBeNull()
    expect(profileForm().hidden).toBe(true)
    expect(document.activeElement).toBe(newProfileSlot())
  })

  it('opens it over a Profiles tab visited before, the tab showing as the date takes the caret (D24)', async () => {
    // A look at the empty Profiles tab first, so its panel is mounted, hidden, when the Summary's button
    // asks for the dialog. The request joins the tab switch's transition, as an Apply's seed does: set
    // at once, the remount opened the dialog over the Summary a beat before the tab behind it switched.
    vi.mocked(fetchProfiles).mockResolvedValue([])
    vi.mocked(fetchBreakdown).mockRejectedValue(new ApiError('no paycheck profiles', 404))
    renderPage('/paycheck')
    await screen.findByRole('button', { name: 'Add a profile' })
    fireEvent.click(screen.getByRole('tab', { name: 'Profiles' }))
    await screen.findByRole('button', { name: '+ New profile' })
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    const add = await screen.findByRole('button', { name: 'Add a profile' })
    const watch = watchProfilesTabAsTheDateFocuses()
    try {
      fireEvent.click(add)
      await screen.findByRole('dialog', { name: 'New profile' })
    } finally {
      watch.restore()
    }
    expect(watch.showing).toEqual([true])
    expect(document.activeElement).toBe(field('Effective date'))
  })

  it('keeps "Choose a profile" a plain tab switch, with no dialog behind it (D24)', async () => {
    // The other 404: the pinned row has gone, rows remain, and the answer is the table.
    vi.mocked(fetchBreakdown).mockRejectedValue(new ApiError('paycheck profile not found', 404))
    renderPage('/paycheck')
    const choose = await screen.findByRole('button', { name: 'Choose a profile' })
    expect(choose.hasAttribute('aria-haspopup')).toBe(false)
    fireEvent.click(choose)
    expect(screen.getByRole('tab', { name: 'Profiles' }).getAttribute('aria-selected')).toBe('true')
    await act(async () => {})
    expect(profileDialog()).toBeNull()
    expect(profileForm().hidden).toBe(true)
    expect(screen.getByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })).toBeTruthy()
  })

  it('opens the dialog on an Apply from Try changes, over the Profiles tab, the date focused and Close offered', async () => {
    vi.mocked(previewPaycheck).mockResolvedValue(previewOf(profile2026))
    renderPage('/paycheck?whatif=trad_401k_pct%3A0.2')
    await screen.findByText('Pay breakdown')
    const apply = screen.getByRole('button', { name: /^Save as profile effective / })
    expect(apply.getAttribute('aria-haspopup')).toBe('dialog')
    fireEvent.click(apply)
    const dialog = await screen.findByRole('dialog', { name: 'New profile' })
    expect(dialog.classList.contains('dialog-l')).toBe(true)
    expect(subtitleOf(dialog)).toBe('starts from the changes you tried')
    expect(screen.getByRole('tab', { name: 'Profiles' }).getAttribute('aria-selected')).toBe('true')
    expect(profileForm().hidden).toBe(false)
    expect(slotRow().hidden).toBe(false)
    expect(document.activeElement).toBe(document.getElementById('paycheck-effective-date'))
    expect(screen.getByRole('button', { name: 'Close the new profile form' })).toBeTruthy()
    // Escape puts the applied draft away like any add's, the caret on the slot it is kept behind — the
    // dialog the remount opened at once hands it back there too, never to <body>.
    fireEvent.keyDown(document.getElementById('paycheck-effective-date')!, { key: 'Escape' })
    expect(profileDialog()).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '+ New profile · draft kept' }))
  })

  // Focus never falls to <body> (spec §1.2): a delete's last fallback is the form's submit, which the
  // parked form hides — so the slot takes the caret instead.
  it('hands the caret to the slot when a delete’s fallback would land in the closed form', async () => {
    // A one-row history that reloads with a row added elsewhere: the delete has no neighbour to
    // hand the caret to, so its fallback is the form's submit — hidden here.
    vi.mocked(fetchProfiles).mockResolvedValueOnce([profile2026]).mockResolvedValueOnce([profile2025])
    renderPage('/paycheck?section=profiles', { toasts: true })
    const remove = await screen.findByRole('button', { name: 'Delete the profile effective Jan 1, 2026' })
    remove.focus()
    fireEvent.click(remove)
    await screen.findByText('Deleted the profile effective Jan 1, 2026')
    expect(profileForm().hidden).toBe(true)
    expect(document.activeElement).toBe(newProfileSlot())
  })

  // Only that fallback moves: with a neighbour row left, a delete lands on the neighbour's kebab
  // (useRecordFeedback.focusAfterDelete) — its Delete sits in the row's menu, which a browser cannot focus
  // while it is closed (2026-12-16 secondary tabs UX spec §3.2) — though the form is closed.
  it('lands a delete on the neighbour row’s kebab with the form closed, not on the slot', async () => {
    vi.mocked(fetchProfiles).mockResolvedValueOnce(PROFILES).mockResolvedValueOnce([profile2025])
    renderPage('/paycheck?section=profiles', { toasts: true })
    const remove = await screen.findByRole('button', { name: 'Delete the profile effective Jan 1, 2026' })
    expect(profileForm().hidden).toBe(true)
    remove.focus()
    fireEvent.click(remove)
    await screen.findByText('Deleted the profile effective Jan 1, 2026')
    expect(profileForm().hidden).toBe(true)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions for the profile effective Jan 1, 2025' }))
  })

  // Spec D10 again: the emptied history no longer opens the form. The delete's fallback, the parked
  // form's submit, is handed to the slot under the emptied history.
  it('leaves the form closed when the last row is deleted, the caret on the slot', async () => {
    vi.mocked(fetchProfiles).mockResolvedValueOnce([profile2026]).mockResolvedValueOnce([])
    renderPage('/paycheck?section=profiles', { toasts: true })
    const remove = await screen.findByRole('button', { name: 'Delete the profile effective Jan 1, 2026' })
    expect(profileForm().hidden).toBe(true)
    remove.focus()
    fireEvent.click(remove)
    await screen.findByText('Deleted the profile effective Jan 1, 2026')
    expect(profileDialog()).toBeNull()
    expect(profileForm().hidden).toBe(true)
    expect(slotRow().hidden).toBe(false)
    expect(document.activeElement).toBe(newProfileSlot())
  })

  // The form's insides (2026-12-08 manage tabs redesign spec §1.1, §1.3, §3.1): the fields in titled
  // groups that follow their own order, the split, Notes, then the foot.
  it('keeps every box in today’s DOM order', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    await openNewProfile()
    const order = [...profileForm().querySelectorAll('input, select')].map((box) => box.id || box.getAttribute('name'))
    expect(order).toEqual([
      'paycheck-effective-date', 'paycheck-annual_salary', 'pay_periods_per_year',
      'paycheck-trad_401k_pct', 'paycheck-roth_401k_pct', 'paycheck-after_tax_401k_pct', 'paycheck-espp_pct',
      'paycheck-withholding_pct', 'paycheck-dental_vision_per_check', 'paycheck-hsa_per_check', 'hsa_coverage',
      'paycheck-match_rate_1', 'paycheck-match_band_1', 'paycheck-match_rate_2', 'paycheck-match_band_2',
      'paycheck-hsa_employer_annual', 'paycheck-hsa_employer_per_dependent', 'hsa_dependents',
      'paycheck-fed_withholding_pct', 'paycheck-state_withholding_pct', 'notes',
    ])
  })

  it('draws five titled groups, the split, Notes and the foot, in that order, under the dialog’s title', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    await openNewProfile()
    const form = profileForm()
    for (const name of ['paycheck-form', 'form-inset']) {
      expect(form.classList.contains(name), name).toBe(true)
    }
    // The raised inset frame is the dialog's to draw now (dialog.css neutralises the inset's frame).
    expect(form.classList.contains('form-inset-raised')).toBe(false)
    // The title row is the dialog's header: what the form does, then the muted mode words.
    const dialog = screen.getByRole('dialog', { name: 'New profile' })
    expect(dialog.querySelector('.dialog-title')?.textContent).toBe('New profile')
    expect(subtitleOf(dialog)).toBe('starts as a copy of the latest profile')
    expect(form.querySelector('.form-inset-head')).toBeNull()
    const legends = [...form.querySelectorAll('fieldset.form-group > legend.form-group-title')].map((legend) => legend.textContent)
    expect(legends).toEqual(['Pay', 'Contributions', 'Withholding & benefits', 'Employer 401(k) match', 'Employer HSA contribution'])
    const groupOf = (label: string) => field(label).closest('fieldset.form-group')?.querySelector('legend')?.textContent
    expect(['Effective date', 'Annual salary', 'Pay periods per year'].map(groupOf)).toEqual(['Pay', 'Pay', 'Pay'])
    expect(['Traditional 401(k) %', 'ESPP %'].map(groupOf)).toEqual(['Contributions', 'Contributions'])
    expect(['Withholding %', 'Dental & vision', 'HSA', 'HSA coverage'].map(groupOf)).toEqual(Array(4).fill('Withholding & benefits'))
    expect(groupOf('Second match band')).toBe('Employer 401(k) match')
    expect(groupOf('Additional individuals covered')).toBe('Employer HSA contribution')
    // Every box sits in the grammar's grid, its label over it in sentence case.
    for (const label of ['Effective date', 'Pay periods per year', 'ESPP %', 'HSA coverage', 'First match band', 'Federal withholding %']) {
      expect(field(label).closest('label')?.classList.contains('form-field'), label).toBe(true)
      expect(field(label).closest('.form-fields'), label).not.toBeNull()
    }
    // The count's caveat sits under its own box, as the ESPP advisory does.
    expect(screen.getByText('Counts only with family coverage.').closest('div.form-field')).toBe(
      field('Additional individuals covered').closest('div.form-field'),
    )
    const details = screen.getByText('Withholding split (optional)').closest('details')!
    const notes = field('Notes').closest('label')!
    for (const name of ['form-field', 'paycheck-notes']) {
      expect(notes.classList.contains(name), name).toBe(true)
    }
    const foot = form.querySelector('.form-inset-foot')!
    for (const name of ['paycheck-form-actions', 'form-inset-foot']) {
      expect(foot.classList.contains(name), name).toBe(true)
    }
    expectInDocumentOrder(form.querySelector('legend')!, screen.getByText('Employer HSA contribution'), details, notes, foot)
    expect(foot.contains(screen.getByRole('button', { name: 'Add profile' }))).toBe(true)
    expect(foot.contains(screen.getByRole('button', { name: 'Close the new profile form' }))).toBe(true)
    // The card's rules line: the two sentences it already had.
    const rules = screen.getByText(/One row per comp change, newest first./)
    for (const name of ['drill-hint', 'form-rules']) {
      expect(rules.classList.contains(name), name).toBe(true)
    }
  })

  it('lines up the foot: the submit, then Cancel or Close, then the status words', async () => {
    renderPage('/paycheck?section=profiles')
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    await openNewProfile()
    type('Notes', 'A note not saved yet')
    const foot = profileForm().querySelector('.form-inset-foot')!
    expectInDocumentOrder(
      screen.getByRole('button', { name: 'Add profile' }),
      screen.getByRole('button', { name: 'Close the new profile form' }),
      screen.getByText('Unsaved changes'),
    )
    expect(foot.contains(screen.getByText('Unsaved changes'))).toBe(true)
    // The rows sit behind the dialog: put the draft away, then edit.
    fireEvent.click(screen.getByRole('button', { name: 'Close the new profile form' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit the profile effective Jan 1, 2025' }))
    type('Notes', 'An edited note')
    expectInDocumentOrder(
      screen.getByRole('button', { name: 'Save profile' }),
      screen.getByRole('button', { name: 'Cancel the profile edit' }),
      screen.getByText('Unsaved changes'),
    )
  })

  it('titles an Edit with the row it changes', async () => {
    renderPage('/paycheck?section=profiles')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2025' }))
    expect(profileForm().hidden).toBe(false)
    const dialog = screen.getByRole('dialog', { name: 'Edit profile' })
    expect(dialog.querySelector('.dialog-title')?.textContent).toBe('Edit profile')
    expect(subtitleOf(dialog)).toBe('effective Jan 1, 2025')
  })

  // Keyed on the row being edited (PaycheckPage.tsx: `key={editingId ?? 'new'}`): a row that stores a
  // split opens the disclosure, and a new profile copied from a row without one starts it shut again.
  it('opens the withholding split for an edited row that stores one, and shuts it for the next new profile', async () => {
    vi.mocked(fetchProfiles).mockResolvedValue([
      profile2026,
      { ...profile2025, fed_withholding_pct: '0.200000000', state_withholding_pct: '0.050000000' },
    ])
    renderPage('/paycheck?section=profiles')
    const details = () => screen.getByText('Withholding split (optional)').closest('details') as HTMLDetailsElement
    fireEvent.click(await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2025' }))
    expect(details().open).toBe(true)
    expect(field('Federal withholding %').value).toBe('20%')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the profile edit' }))
    await openNewProfile()
    expect(details().open).toBe(false)
    expect(field('Federal withholding %').value).toBe('')
  })

  it('says an Apply’s form starts from the changes tried, until a save refills it from a row', async () => {
    vi.mocked(previewPaycheck).mockResolvedValue(previewOf(profile2026))
    renderPage('/paycheck?whatif=trad_401k_pct%3A0.2')
    await screen.findByText('Pay breakdown')
    fireEvent.click(screen.getByRole('button', { name: /^Save as profile effective / }))
    expect(subtitleOf(await screen.findByRole('dialog', { name: 'New profile' }))).toBe('starts from the changes you tried')
    type('Effective date', '2026-07-01')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(profileDialog()).toBeNull())
    // The save's reseed refilled the form from the newest row: a copy again, and the words say so.
    await openNewProfile()
    expect(subtitleOf(screen.getByRole('dialog', { name: 'New profile' }))).toBe('starts as a copy of the latest profile')
  })

  it('says a copy again once an Edit begun after an Apply ends', async () => {
    vi.mocked(previewPaycheck).mockResolvedValue(previewOf(profile2026))
    renderPage('/paycheck?whatif=trad_401k_pct%3A0.2')
    await screen.findByText('Pay breakdown')
    fireEvent.click(screen.getByRole('button', { name: /^Save as profile effective / }))
    expect(subtitleOf(await screen.findByRole('dialog', { name: 'New profile' }))).toBe('starts from the changes you tried')
    // The rows sit behind the dialog: the applied draft is put away (kept) before an Edit.
    fireEvent.click(screen.getByRole('button', { name: 'Close the new profile form' }))
    // An Edit refills the form from its row: the changes tried are no longer in it.
    fireEvent.click(screen.getByRole('button', { name: 'Edit the profile effective Jan 1, 2025' }))
    expect(subtitleOf(screen.getByRole('dialog', { name: 'Edit profile' }))).toBe('effective Jan 1, 2025')
    // Cancel reseeds a copy of the newest row, and the edit's end closes the dialog.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the profile edit' }))
    expect(profileDialog()).toBeNull()
    await openNewProfile()
    expect(subtitleOf(screen.getByRole('dialog', { name: 'New profile' }))).toBe('starts as a copy of the latest profile')
  })

  it('names no source for a new profile when there is none to copy', async () => {
    vi.mocked(fetchProfiles).mockResolvedValue([])
    vi.mocked(fetchBreakdown).mockRejectedValue(new ApiError('no paycheck profiles', 404))
    renderPage('/paycheck?section=profiles')
    await screen.findByRole('button', { name: '+ New profile' })
    await openNewProfile()
    const dialog = screen.getByRole('dialog', { name: 'New profile' })
    expect(dialog.querySelector('.dialog-title')?.textContent).toBe('New profile')
    expect(dialog.querySelector('.dialog-subtitle')).toBeNull()
  })
})

describe('PaycheckPage — an Apply lands in the Profiles tab (2026-12-08 manage tabs redesign spec §1.6)', () => {
  // One animation frame, under act so whatever it sets off settles before the next line.
  const frame = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))

  // Back on Try changes after a look at Profiles: the Apply remounts a panel the page already holds,
  // in a tab with a depth of its own for the tab switch to restore.
  async function backFromProfiles() {
    vi.mocked(previewPaycheck).mockResolvedValue(previewOf(profile2026))
    renderPage('/paycheck?whatif=trad_401k_pct%3A0.2')
    await screen.findByText('Pay breakdown')
    fireEvent.click(screen.getByRole('tab', { name: 'Profiles' }))
    await screen.findAllByRole('button', { name: /^Edit the profile effective/ })
    fireEvent.click(screen.getByRole('tab', { name: 'Try changes' }))
    await screen.findByText('Pay breakdown')
  }

  it('opens the dialog over a Profiles tab visited before, the tab showing as the date takes the caret', async () => {
    // The Apply's seed joins the tab switch's transition, so the keyed remount — and the dialog it
    // opens — commits with the Profiles tab showing: set at once, it opened over Try changes, and its
    // Close would hand the caret back to a slot in a hidden tab.
    await backFromProfiles()
    const watch = watchProfilesTabAsTheDateFocuses()
    try {
      fireEvent.click(screen.getByRole('button', { name: /^Save as profile effective / }))
      await screen.findByRole('dialog', { name: 'New profile' })
    } finally {
      watch.restore()
    }
    expect(document.activeElement).toBe(document.getElementById('paycheck-effective-date'))
    expect(watch.showing).toEqual([true])
  })

  // The batch-2 choreography (re-centring the date a frame after the tab's scroll restore) is gone with
  // the inset: the date is in the dialog, whose opening focus is the whole landing, and a scrollIntoView
  // would only scroll the page behind the scrim.
  it('scrolls nothing on an Apply: the dialog’s opening focus is the whole landing', async () => {
    const scrollIntoView = stubScrollIntoView()
    await backFromProfiles()
    fireEvent.click(screen.getByRole('button', { name: /^Save as profile effective / }))
    await screen.findByRole('dialog', { name: 'New profile' })
    for (let i = 0; i < 3; i += 1) await frame()
    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(document.getElementById('paycheck-effective-date'))
  })
})

// Page-scoped CSS does not reach a dialog: it is portaled to <body>, out of .paycheck-page, the card and
// the tab panel (2026-12-09 dialog surfaces spec §10.3). The form's rules are anchored on its own classes
// (paycheckCss.test.ts); here every selector of PaycheckPage.css meets the open form itself. Inline is
// <Dialog keepMounted> outside a provider, which draws the form in place, in the card — where the inset was.
describe('PaycheckPage.css reaches the profile form in the dialog as it did inline (spec §10.3)', () => {
  const css = readFileSync(path.resolve(__dirname, 'PaycheckPage.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  // Every selector as written, the list split at its top-level commas only (`:is(a, b)` stays whole); a
  // pseudo-element or a pointer/focus/popover state is matched on its element.
  const SELECTORS = [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)]
    .flatMap(([, list]) => {
      const parts: string[] = []
      let depth = 0
      let start = 0
      for (let i = 0; i < list.length; i++) {
        if (list[i] === '(') depth++
        else if (list[i] === ')') depth--
        else if (list[i] === ',' && depth === 0) {
          parts.push(list.slice(start, i))
          start = i + 1
        }
      }
      return [...parts, list.slice(start)]
    })
    .map((selector) => selector.trim().replace(/\s+/g, ' '))
  const matchable = (selector: string) =>
    selector.replace(/::[\w-]+/g, '').replace(/:(hover|focus-visible|focus-within|focus|active|popover-open)\b/g, '')
  /** For the open form and each element in it, in document order, the PaycheckPage.css selectors it matches. */
  const matchesOf = (form: HTMLFormElement) =>
    [form, ...form.querySelectorAll('*')].map((element) => SELECTORS.filter((selector) => element.matches(matchable(selector))))

  it('styles every element of the open form with the same PaycheckPage.css rules in the dialog as inline', async () => {
    render(<MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter>)
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    fireEvent.click(newProfileSlot())
    expect(profileForm().hidden).toBe(false)
    expect(profileForm().closest('.paycheck-page .card')).not.toBeNull()
    const inline = matchesOf(profileForm())
    cleanup()

    renderPage('/paycheck?section=profiles')
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    await openNewProfile()
    expect(profileForm().closest('.paycheck-page')).toBeNull()
    const inDialog = matchesOf(profileForm())
    expect(inDialog).toEqual(inline)
    // Not an empty agreement: each of the form's own rules lands on it...
    const landed = new Set(inDialog.flat())
    const own = SELECTORS.filter((selector) => selector.startsWith('.paycheck-form'))
    expect(own.length).toBeGreaterThan(0)
    for (const selector of own) expect(landed.has(selector), selector).toBe(true)
    // ...and no page-scoped rule touches it, here or inline: they style what stays on the page.
    expect([...landed].filter((selector) => selector.startsWith('.paycheck-page'))).toEqual([])
    // The card's rules line is the card's, on the page under the dialog.
    expect(screen.getByText(/One row per comp change, newest first\./).closest('.paycheck-page .card')).not.toBeNull()
  })
})

describe('PaycheckPage — loading', () => {
  it('offers a retry when the profiles load fails, with no stale cue behind it', async () => {
    vi.mocked(fetchProfiles).mockRejectedValueOnce(new ApiError('profiles unavailable', 503))
    renderPage('/paycheck?section=profiles')

    expect(await screen.findByText("Couldn't load the profiles — the server had a problem (HTTP 503)")).toBeTruthy()
    // One banner for the page needs no disambiguating label (motion spec §9).
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('$188,930.00', { selector: '.paycheck-scroll td' })).toBeTruthy()
    expect(screen.queryByText("Couldn't load the profiles — the server had a problem (HTTP 503)")).toBeNull()
  })

  it('says the table may be behind when a RELOAD fails, and keeps the rows', async () => {
    vi.mocked(fetchProfiles)
      .mockResolvedValueOnce(PROFILES)
      .mockRejectedValueOnce(new ApiError('profiles unavailable', 503))
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await openNewProfile()

    type('Notes', 'half-typed profile')
    // The rows sit behind the open dialog: put the draft away (kept), then delete.
    fireEvent.click(screen.getByRole('button', { name: 'Close the new profile form' }))
    fireEvent.click(
      screen.getByRole('button', { name: 'Delete the profile effective Jan 1, 2025' }),
    )
    await waitFor(() => expect(vi.mocked(fetchProfiles)).toHaveBeenCalledTimes(2))

    expect(
      await screen.findByText(
        "Couldn't load the profiles — the server had a problem (HTTP 503). Showing earlier data for the profiles.",
      ),
    ).toBeTruthy()
    expect(screen.getByText('$188,930.00', { selector: '.paycheck-scroll td' })).toBeTruthy()
    // The draft rode out the failed reload in the parked form, and the slot still says so.
    expect(field('Notes').value).toBe('half-typed profile')
    expect(newProfileSlot().textContent).toBe('+ New profile · draft kept')
  })

  it('keeps a row chosen DURING a write when the write lands', async () => {
    // Review M1. A profile's own save now runs under its dialog, the rows inert behind it, so no row
    // can be pressed while a save is in flight (2026-12-09 dialog surfaces); a delete runs on the open
    // page, and its refetch takes the same path (onProfilesChanged's reselectWith).
    const write = deferred<{ batchId: string | null }>()
    vi.mocked(deleteProfile).mockReturnValueOnce(write.promise)
    vi.mocked(fetchBreakdown)
      .mockResolvedValueOnce(breakdownOf(profile2026)) // the mount
      .mockResolvedValueOnce(breakdown2025) // the row pressed mid-delete
      .mockResolvedValueOnce(breakdown2025) // the write's own refetch
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')

    fireEvent.click(screen.getByRole('button', { name: 'Delete the profile effective Jan 1, 2026' }))
    await waitFor(() => expect(vi.mocked(deleteProfile)).toHaveBeenCalledTimes(1))

    // The user does not wait for the write: this row is pressed while it is still in flight.
    fireEvent.click(screen.getByRole('button', { name: 'Show the breakdown for Jan 1, 2025' }))
    await waitFor(() => expect(vi.mocked(fetchBreakdown)).toHaveBeenCalledTimes(2))
    expect(vi.mocked(fetchBreakdown).mock.calls[1][0]).toBe(2)

    await act(async () => {
      write.resolve({ batchId: 'profile-batch' })
    })

    await waitFor(() => expect(vi.mocked(fetchBreakdown)).toHaveBeenCalledTimes(3))
    // The write refetches the selection as it is NOW, not the one it closed over when it
    // was submitted — otherwise the resolving promise silently undoes the row press.
    expect(vi.mocked(fetchBreakdown).mock.calls[2][0]).toBe(2)
    await netPayShows('$2,984.91')
  })

  it('lets only the NEWEST of two overlapping breakdowns land', async () => {
    const slow = deferred<PaycheckBreakdownOut>()
    const fast = deferred<PaycheckBreakdownOut>()
    vi.mocked(fetchBreakdown)
      .mockResolvedValueOnce(breakdownOf(profile2026)) // the mount
      .mockReturnValueOnce(slow.promise) // the 2025 row
      .mockReturnValueOnce(fast.promise) // back to the current one
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')

    fireEvent.click(screen.getByRole('button', { name: 'Show the breakdown for Jan 1, 2025' }))
    await waitFor(() => expect(vi.mocked(fetchBreakdown)).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('tab', { name: 'Profiles' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show the current profile' }))
    await waitFor(() => expect(vi.mocked(fetchBreakdown)).toHaveBeenCalledTimes(3))

    fast.resolve(breakdownOf(profile2026, { net_pay: '2222.22' }))
    await netPayShows('$2,222.22')

    await act(async () => {
      slow.resolve(breakdown2025)
    })
    // The older request answers LAST and must not replace the waterfall the user is
    // looking at — the seq ref, not the network, decides which one is on screen.
    expect(screen.queryByText('$2,984.91')).toBeNull()
    expect(line('Net pay')).toBe('$2,222.22')
  })
})

describe('PaycheckPage — the flow card', () => {
  it('draws the flow beside the waterfall from the same payload, zero branches omitted', async () => {
    renderPage('/paycheck?section=summary')
    await netPayLanded()

    expect(screen.getByText('Where each check goes')).toBeTruthy()
    const marker = screen.getByTestId('echart')
    // The golden fixture's roth_401k is 0.00 — its node is omitted outright.
    expect(marker.getAttribute('data-nodes')).toBe(
      'Gross,Taxable,Post-tax,Traditional 401(k),Dental & vision,HSA,Withholding,After-tax 401(k),ESPP,Net pay',
    )
    // The caption says what the colours mean NOW (2026-09-23 spec §C2): net pay is the grey
    // take-home, and the kept lines (Roth, after-tax 401(k), HSA) are not all green, so "green is
    // what you keep" would be wrong. Withholding, Traditional 401(k) and ESPP wear the registry
    // colours they wear across the app. The legend is standing copy, so it rides the title's ⓘ
    // (2026-12-15 calmer chart cards), not a paragraph under the flow.
    expect(screen.queryByText(/Gray is the check itself/)).toBeNull()
    fireEvent.focus(screen.getByRole('button', { name: /^About The table's own/ }))
    const caption = screen.getByRole('tooltip').textContent ?? ''
    expect(caption).toContain('Gray is the check itself')
    expect(caption).toContain('the net pay that reaches your account')
    expect(caption).toContain('withholding wears the tax color')
    expect(caption).toContain('Traditional 401(k) and ESPP their savings colors')
    expect(caption).not.toMatch(/green is what you keep/)
  })

  it('shows the guard sentence instead of a chart when a figure is negative', async () => {
    vi.mocked(fetchBreakdown).mockResolvedValue(
      breakdownOf(profile2026, { net_pay: '-120.00' }),
    )
    renderPage('/paycheck?section=summary')
    await netPayShows('-$120.00')

    // The table (which handles negatives fine) stays; the sankey steps aside (spec §4).
    expect(screen.getByText(/deductions exceed pay — see the table/)).toBeTruthy()
    expect(screen.queryByTestId('echart')).toBeNull()
    // …and the card's node legend goes with it: "Gray is the check itself …
    // Hover a node to trace its flows" under the guard sentence describes a chart that
    // is not on the page.
    expect(screen.queryByText(/Gray is the check itself/)).toBeNull()
    expect(screen.queryByText(/Hover a node to trace its flows/)).toBeNull()
    // Nor does the ⓘ, where the legend lives while there is a chart.
    fireEvent.focus(screen.getByRole('button', { name: /^About The table's own/ }))
    expect(screen.getByRole('tooltip').textContent).not.toMatch(/Gray is the check itself|Hover a node/)
  })

  it("names the sankey for assistive tech and offers the card's export row", async () => {
    renderPage('/paycheck?section=summary')
    await screen.findByText('Where each check goes')
    expect(screen.getByLabelText('Sankey flow of one paycheck from gross to net')).toBeTruthy()
    // Mounted through ChartCard: PNG/Copy/CSV/Table (F12).
    expect(screen.getByRole('group', { name: 'Export paycheck-flow' })).toBeTruthy()
  })

  it('lays the breakdown beside the flow in a card grid, with the pace strip full width beneath', async () => {
    // The golden fixture carries no pace rows, so PacePanel draws nothing: the strip this test
    // is about only exists with a limit to walk.
    vi.mocked(fetchBreakdown).mockResolvedValue(
      breakdownOf(profile2026, {
        pace: [
          {
            key: 'limit_401k_elective',
            label: '401(k) elective deferral',
            annualized: '24560.90',
            so_far: '16373.93',
            limit: '24500.00',
            ratio: '1.0025',
            tone: 'over',
          },
        ],
      }),
    )
    renderPage('/paycheck?section=summary')
    await netPayLanded()

    // 2026-09-13 polish spec §12 (audit W1: the waterfall used 41% of a full-width card).
    const grid = document.querySelector('.paycheck-summary-grid') as HTMLElement
    expect(grid.classList.contains('card-grid')).toBe(true)
    const children = Array.from(grid.children)
    expect(children).toHaveLength(2)
    expect(children[0].classList.contains('card')).toBe(true)
    expect(children[0].classList.contains('span-6')).toBe(true)
    expect(children[0].textContent).toContain('Per-check breakdown')
    // ChartCard mounts through ChartSurface: the grid child is its span-6 slot, the card inside.
    expect(children[1].classList.contains('span-6')).toBe(true)
    expect(children[1].querySelector('.chart-card')?.textContent).toContain('Where each check goes')
    // The flow's plot FLOOR sits under the breakdown (2026-09-25 polish review): the list is 456px at
    // 1440 and the flow card 173px of chrome plus its plot, so at 320 the pair stood at the flow's 493
    // and left a 37px blank band under NET PAY. At 280 (453) the breakdown sets the row and the plot
    // fills what is left (spec §3.1's fill).
    expect((children[1].querySelector('.chart-card') as HTMLElement).style.getPropertyValue('--chart-h')).toBe('280px')
    expect(children[1].querySelector('.chart-card')?.classList.contains('chart-card-fill')).toBe(true)
    // The pace strip is NOT in the grid: it keeps the full width under the pair.
    const pace = screen.getByRole('region', { name: 'Contribution pace' })
    expect(grid.contains(pace)).toBe(false)
    expectInDocumentOrder(grid, pace)
  })
})

describe('PaycheckPage — snapshot cache (2026-08-27 spec §1)', () => {
  it('paints the waterfall instantly from a seeded breakdown and still revalidates', () => {
    setSnapshot('paycheck:breakdown:current', breakdownOf(profile2026))
    // Never-resolving fetch: whatever is on screen came from the seed alone.
    vi.mocked(fetchBreakdown).mockReturnValue(new Promise(() => {}))
    renderPage('/paycheck?section=summary')
    expect(line('Gross')).toBe('$7,872.08')
    expect(screen.queryByText('Loading the breakdown…')).toBeNull()
    // The flow card rides the same payload and renders still on a cached paint.
    expect(screen.getByTestId('echart').getAttribute('data-animate')).toBe('false')
    expect(vi.mocked(fetchBreakdown)).toHaveBeenCalledTimes(1)
  })

  it('seeds the profile table from its own key', () => {
    setSnapshot('paycheck:profiles', PROFILES)
    vi.mocked(fetchProfiles).mockReturnValue(new Promise(() => {}))
    vi.mocked(fetchBreakdown).mockReturnValue(new Promise(() => {}))
    renderPage('/paycheck?section=profiles')
    // Both effective dates are on screen before either request answers.
    expect(screen.getByText('Jan 1, 2026')).toBeTruthy()
    expect(screen.getByText('Jan 1, 2025')).toBeTruthy()
  })

  it('a changed revalidation payload updates the waterfall and re-arms the flow', async () => {
    setSnapshot('paycheck:breakdown:current', breakdownOf(profile2026))
    vi.mocked(fetchBreakdown).mockResolvedValue(breakdown2025)
    renderPage('/paycheck?section=summary')
    expect(line('Gross')).toBe('$7,872.08')
    await waitFor(() => expect(line('Gross')).toBe('$6,750.00'))
    expect(screen.getByTestId('echart').getAttribute('data-animate')).toBe('true')
  })

  it('leaves the flow still when the revalidation payload is identical', async () => {
    setSnapshot('paycheck:breakdown:current', breakdownOf(profile2026))
    renderPage('/paycheck?section=summary')
    await waitFor(() => expect(fetchBreakdown).toHaveBeenCalledTimes(1))
    await act(async () => {})
    expect(screen.getByTestId('echart').getAttribute('data-animate')).toBe('false')
  })
})

describe('PaycheckPage — shell scope', () => {
  it('the scope row shows the two people without All or Joint, primary pressed by default', async () => {
    twoEarners()
    renderPage('/paycheck?section=summary')

    await screen.findByRole('group', { name: 'Whose' })
    // A paycheck belongs to ONE person (spec §6): there is no household paycheck to add up
    // and no joint one to file, so neither chip exists.
    expect(screen.queryByRole('button', { name: 'All' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Joint' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Me' }).getAttribute('aria-pressed')).toBe('true')
    // The page's own switcher is gone — the scope row IS the person picker now.
    expect(document.querySelector('.paycheck-person-row')).toBeNull()
    expect(document.querySelector('.page-header')).toBeNull()
    expect(document.querySelector('.page-frame-header h1')?.textContent).toBe('Paycheck')
  })

  it('?owner=<partner> fetches that person’s breakdown; the primary means no person param', async () => {
    twoEarners()
    renderPage(`/paycheck?owner=${SAM.id}`)

    await waitFor(() =>
      expect(vi.mocked(fetchBreakdown)).toHaveBeenLastCalledWith(undefined, SAM.id),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Me' }))
    // The primary carries NO person param on the wire — the request this page has always
    // made — even though the URL now names them.
    await waitFor(() =>
      expect(vi.mocked(fetchBreakdown)).toHaveBeenLastCalledWith(undefined, undefined),
    )
    expect(screen.getByTestId('location').textContent).toContain(`owner=${ME.id}`)
  })

  it('Apply from Try it pre-fills the profile form and leaves it ready to save', async () => {
    vi.mocked(previewPaycheck).mockResolvedValue(previewOf(profile2026))
    renderPage('/paycheck?whatif=trad_401k_pct%3A0.2')
    await screen.findByText('Pay breakdown')
    fireEvent.click(screen.getByRole('button', { name: /^Save as profile effective / }))
    const trad = (await screen.findAllByLabelText('Traditional 401(k) %'))[0] as HTMLInputElement
    expect(trad.value).toBe('20%') // AmountInput's blurred echo of the seeded "20"
    const date = document.getElementById('paycheck-effective-date') as HTMLInputElement
    expect(date.value).toMatch(/^\d{4}-\d{2}-01$/)
    expect(document.activeElement).toBe(date)
    expect(createProfile).not.toHaveBeenCalled()
    expect(updateProfile).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() => expect(createProfile).toHaveBeenCalledOnce())
    expect(vi.mocked(createProfile).mock.calls[0][0]).toMatchObject({ trad_401k_pct: '0.2' })
  })

  it('never hands one person’s applied scenario to another person’s form', async () => {
    const scrollIntoView = stubScrollIntoView()
    twoEarners()
    vi.mocked(previewPaycheck).mockResolvedValue(previewOf(profile2026))
    renderPage('/paycheck?whatif=trad_401k_pct%3A0.2')
    await screen.findByText('Pay breakdown')
    fireEvent.click(screen.getByRole('button', { name: /^Save as profile effective / }))
    expect(((await screen.findAllByLabelText('Traditional 401(k) %'))[0] as HTMLInputElement).value).toBe('20%')
    expect(screen.getByRole('dialog', { name: 'New profile' })).toBeTruthy()
    // The dialog's opening focus lands the caret; nothing scrolls the page under the scrim.
    expect(scrollIntoView).not.toHaveBeenCalled()

    // The chips sit behind the dialog: put the applied draft away first, then switch person.
    fireEvent.click(screen.getByRole('button', { name: 'Close the new profile form' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sam' }))
    await waitFor(() => expect(((screen.getAllByLabelText('Traditional 401(k) %'))[0] as HTMLInputElement).value).toBe('6%'))
    // Sam's own latest row seeds Sam's carry-forward form — 6%, never the 20% modelled for
    // the primary — and no dialog opens by itself for a form nobody just asked for.
    const trad = (await screen.findAllByLabelText('Traditional 401(k) %'))[0] as HTMLInputElement
    expect(trad.value).toBe('6%')
    expect(profileDialog()).toBeNull()
    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(document.activeElement).not.toBe(document.getElementById('paycheck-effective-date'))
  })

  it('drops an applied seed when the household lands and re-scopes the profile list', async () => {
    // `forKey`'s OTHER remount reason, and the one the person-chip test cannot reach: the
    // profiles usually land before the household, so an Apply made in that first instant
    // belongs to the UNSCOPED panel. When `switchable` flips, the panel remounts and
    // re-seeds from the primary's own latest row — the seed does not follow it across, and
    // nothing scrolls or steals focus a second time for a form nobody just asked for.
    const scrollIntoView = stubScrollIntoView()
    const gate = deferred<HouseholdOut>()
    vi.mocked(fetchHousehold).mockReturnValue(gate.promise)
    vi.mocked(fetchProfiles).mockResolvedValue(TWO_PERSON_PROFILES)
    routeBreakdowns()
    vi.mocked(previewPaycheck).mockResolvedValue(previewOf(profile2026))
    renderPage('/paycheck?whatif=trad_401k_pct%3A0.2')

    await screen.findByText('Pay breakdown')
    expect(screen.queryByRole('button', { name: 'Sam' })).toBeNull() // household still in flight
    fireEvent.click(screen.getByRole('button', { name: /^Save as profile effective / }))
    expect(((await screen.findAllByLabelText('Traditional 401(k) %'))[0] as HTMLInputElement).value).toBe('20%')
    expect(screen.getByRole('dialog', { name: 'New profile' })).toBeTruthy()
    expect(scrollIntoView).not.toHaveBeenCalled()

    gate.resolve(household({ people: [ME, SAM] }))
    await screen.findByRole('button', { name: 'Sam' })

    // The carry-forward seed is back: my own latest row, not the 20% modelled a moment ago — and the
    // remounted panel opens no dialog of its own (the applied one went with the panel it belonged to).
    await waitFor(() =>
      expect(((screen.getAllByLabelText('Traditional 401(k) %'))[0] as HTMLInputElement).value).toBe('13%'),
    )
    expect(profileDialog()).toBeNull()
    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(document.activeElement).not.toBe(document.getElementById('paycheck-effective-date'))
  })
})

describe('PaycheckPage — two earners (2026-08-27 spec §5)', () => {
  it('seeds the carry-forward form from the PRIMARY’s latest row even when the household lands late', async () => {
    // Production on 2026-09-03: the partner's profile was the newest row overall, the
    // household answered after the profiles did, and the primary's "new profile" form came
    // up pre-filled with the partner's salary and percentages.
    const gate = deferred<HouseholdOut>()
    vi.mocked(fetchHousehold).mockReturnValue(gate.promise)
    vi.mocked(fetchProfiles).mockResolvedValue(TWO_PERSON_PROFILES)
    routeBreakdowns()
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    // The profiles are on screen and the household is still in flight.
    expect(screen.queryByRole('button', { name: 'Sam' })).toBeNull()

    gate.resolve(household({ people: [ME, SAM] }))
    await screen.findByRole('button', { name: 'Sam' })

    // My newest row is the 2026 one — never Sam's 120,000.
    await waitFor(() => expect(field('Annual salary').value).toBe('$188,930.00'))
    await openNewProfile()
    expect(field('Traditional 401(k) %').value).toBe('13%')
    expect(field('Notes').value).toBe('')
  })

  it('shows no switcher at all for a one-person household', async () => {
    renderPage('/paycheck?section=summary')
    await netPayLanded()
    await waitFor(() => expect(vi.mocked(fetchHousehold)).toHaveBeenCalled())
    // Nothing to switch between: a one-option control is not an affordance, it is noise.
    expect(screen.queryByRole('group', { name: 'Whose' })).toBeNull()
  })

  it('renders one chip per person, primary first, with the primary lit', async () => {
    twoEarners()
    renderPage('/paycheck?section=summary')
    const chips = await screen.findByRole('group', { name: 'Whose' })
    // Primary first, then everyone else by id — the same order NetWorthPage's owner chips
    // use, so a person sits in the same place on both pages.
    expect([...chips.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Me',
      'Sam',
    ])
    expect(screen.getByRole('button', { name: 'Me' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'Sam' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('switches the waterfall to the chip’s person and drops the pinned row', async () => {
    twoEarners()
    renderPage('/paycheck?section=summary')
    await screen.findByRole('group', { name: 'Whose' })

    // Pin a row of MY history first: the switch has to abandon it, or the next request
    // would ask for one person's profile id under another person's scope.
    fireEvent.click(screen.getByRole('tab', { name: 'Profiles' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show the breakdown for Jan 1, 2025' }))
    await netPayShows('$2,984.91')

    vi.mocked(fetchBreakdown).mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Sam' }))

    await waitFor(() => expect(vi.mocked(fetchBreakdown)).toHaveBeenCalledTimes(1))
    // The household tile's own legs are keyed on the household, not on the chip, so they
    // do not re-fire here — this one call is the page's, with the pin dropped.
    expect(vi.mocked(fetchBreakdown).mock.calls[0]).toEqual([undefined, SAM.id])
    expect(await screen.findByText('Per-check breakdown — effective Mar 1, 2026')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sam' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'Me' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('filters the history to the chip’s person and reseeds the form from THEIR latest row', async () => {
    twoEarners()
    renderPage('/paycheck?section=profiles')
    await screen.findByRole('group', { name: 'Whose' })

    // My two rows, and no sign of Sam's — one list on the wire, grouped here.
    await waitFor(() => expect(screen.queryByText('Mar 1, 2026')).toBeNull())
    expect(screen.getByText('Jan 1, 2026')).toBeTruthy()
    expect(screen.getByText('Jan 1, 2025')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Sam' }))

    await waitFor(() => expect(screen.getByText('Mar 1, 2026')).toBeTruthy())
    expect(screen.queryByText('Jan 1, 2025')).toBeNull()
    // The carry-forward form is Sam's now: a half-typed row of mine surviving the switch
    // would be filed under Sam on the next save.
    await waitFor(() => expect(field('Annual salary').value).toBe('$120,000.00'))
    await openNewProfile()
    expect(field('Traditional 401(k) %').value).toBe('6%')
  })

  it('carries the picked person on a create, and nothing at all on the primary’s', async () => {
    twoEarners()
    renderPage('/paycheck?section=profiles')
    await screen.findByRole('group', { name: 'Whose' })
    await openNewProfile()

    type('Effective date', '2026-09-01')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    // The primary's create carries NO person_id: absent resolves to the primary
    // server-side, which is what keeps the single-earner request byte-identical (§4.1).
    expect(Object.keys(vi.mocked(createProfile).mock.calls[0][0])).not.toContain('person_id')

    // The chips sit behind the dialog until the add's save closes it (spec D15).
    await waitFor(() => expect(profileDialog()).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Sam' }))
    await waitFor(() => expect(field('Annual salary').value).toBe('$120,000.00'))
    await openNewProfile()
    type('Effective date', '2026-09-01')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(2))
    expect(vi.mocked(createProfile).mock.calls[1][0].person_id).toBe(SAM.id)
  })

  it('keeps the whole page when the household endpoint fails', async () => {
    vi.mocked(fetchHousehold).mockRejectedValue(new ApiError('household down', 503))
    vi.mocked(fetchProfiles).mockResolvedValue(TWO_PERSON_PROFILES)
    renderPage('/paycheck?section=summary')
    await netPayLanded()
    await waitFor(() => expect(vi.mocked(fetchHousehold)).toHaveBeenCalled())

    // The switcher is an affordance; losing it must cost the chips and nothing else.
    expect(screen.queryByRole('group', { name: 'Whose' })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    // The history degrades to today's WHOLE list rather than an empty table: with no
    // household there is no person to filter by, and an empty table would be a lie.
    fireEvent.click(screen.getByRole('tab', { name: 'Profiles' }))
    expect(screen.getByText('Mar 1, 2026')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Profiles' }))
    expect(screen.getByText('Jan 1, 2026')).toBeTruthy()
  })

  it('adds the two in-force nets into a household take-home tile', async () => {
    twoEarners()
    renderPage('/paycheck?section=summary')

    expect(await screen.findByText('Household take-home')).toBeTruthy()
    // 6768.33 + 5231.34. Each leg is the AUTHORITATIVE monthly figure of one person's
    // in-force profile — never a sum of the display-rounded waterfall lines (rule 9).
    expect(screen.getByText('$11,999.67')).toBeTruthy()
    // The copy says exactly what was added, so the tile can never be read as a forecast — in
    // the tile's own delta slot now, never a caption on the page background (spec §10).
    expect(screen.getByText('Household take-home').closest('.stat-tile')?.querySelector('.stat-delta')?.textContent).toBe(
      'Me $6,768 · Sam $5,231',
    )
    // Both legs ask for the IN-FORCE profile, so neither carries a profile_id.
    expect(vi.mocked(fetchBreakdown).mock.calls).toContainEqual([undefined, SAM.id])
    expect(
      vi.mocked(fetchBreakdown).mock.calls.every((call) => call[0] === undefined),
    ).toBe(true)
  })

  it('leaves the tile out when the partner has no profile in force', async () => {
    twoEarners(new ApiError('no paycheck profiles', 404))
    renderPage('/paycheck?section=summary')
    await screen.findByRole('group', { name: 'Whose' })
    await waitFor(() =>
      expect(vi.mocked(fetchBreakdown).mock.calls).toContainEqual([undefined, SAM.id]),
    )

    // Absent, not half-true: one person's net is not a household take-home (spec §6).
    expect(screen.queryByText('Household take-home')).toBeNull()
    // ...and the failure costs the TILE only — my own waterfall is untouched and no
    // banner is raised, because nothing the page promised has failed.
    expect(line('Net pay')).toBe('$3,384.16')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('leaves the tile out for a one-person household', async () => {
    renderPage('/paycheck?section=summary')
    await netPayLanded()
    await waitFor(() => expect(vi.mocked(fetchHousehold)).toHaveBeenCalled())
    expect(screen.queryByText('Household take-home')).toBeNull()
    // The partner legs never fire, so the single-earner page costs exactly one breakdown
    // request — what it cost before this batch.
    expect(vi.mocked(fetchBreakdown)).toHaveBeenCalledTimes(1)
  })

  it('refreshes the household tile after a profile write', async () => {
    twoEarners()
    renderPage('/paycheck?section=profiles')
    await screen.findByLabelText('Effective date')
    await waitFor(() => expect(fetchBreakdown).toHaveBeenCalledTimes(3))
    vi.mocked(fetchBreakdown).mockClear()
    await openNewProfile()

    type('Effective date', '2026-09-01')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))

    // A new profile can change WHOSE profile is in force, so both legs go out again — a
    // stale household figure is wrong money on screen, which is worse than no figure.
    await waitFor(() => expect(vi.mocked(fetchBreakdown)).toHaveBeenCalledTimes(3))
    expect(vi.mocked(fetchBreakdown).mock.calls).toContainEqual([undefined, SAM.id])
  })

  it('renders byte-identically for a one-person household', async () => {
    // The default arrangement IS the one-person one, which is the point of this file: every
    // test above is the pre-batch page, unedited. This one states the invariant outright so
    // a future change to the chips cannot leak into the single-earner page unnoticed.
    renderPage('/paycheck?section=summary')
    await netPayLanded()
    await waitFor(() => expect(vi.mocked(fetchHousehold)).toHaveBeenCalled())

    // 1. No switcher, no household tile — nothing to switch between, and one person's net
    //    is not a household sum.
    expect(screen.queryByRole('group', { name: 'Whose' })).toBeNull()
    expect(screen.queryByText('Household take-home')).toBeNull()
    // 2. ONE breakdown request, with NEITHER param: the partner legs never fire, so the
    //    page costs exactly what it cost before this batch.
    expect(vi.mocked(fetchBreakdown)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetchBreakdown).mock.calls[0]).toEqual([undefined, undefined])
    // 3. The ORIGINAL snapshot key. A person suffix here would cold-start every first
    //    paint on this page for the household this app has had until now (spec §1); the
    //    suffix exists only for an explicitly-picked partner.
    expect(getSnapshot<PaycheckBreakdownOut>('paycheck:breakdown:current')).toBeTruthy()
    // 4. The history is unfiltered and the form is the carry-forward one, as before.
    fireEvent.click(screen.getByRole('tab', { name: 'Profiles' }))
    expect(screen.getByText('Jan 1, 2026')).toBeTruthy()
    expect(screen.getByText('Jan 1, 2025')).toBeTruthy()
    await openNewProfile()
    expect(field('Annual salary').value).toBe('$188,930.00')
  })

  it('prints each person’s take-home in the household tile’s delta, with no orphan caption', async () => {
    twoEarners()
    renderPage('/paycheck?section=summary')
    // The legs are the profiles in force: mine at $6,768.33 a month, Sam's at $5,231.34.
    const tile = (await screen.findByText('Household take-home')).closest('.stat-tile') as HTMLElement
    expect(tile.textContent).toContain('$11,999.67')
    expect(tile.querySelector('.stat-delta')?.textContent).toBe('Me $6,768 · Sam $5,231')
    // The caption that floated under the tile on the page background is gone (spec §10, audit T1).
    expect(screen.queryByText(/the profile in force for each person/)).toBeNull()
    expect(document.querySelector('.paycheck-tiles')?.parentElement?.querySelector('.drill-hint')).toBeNull()
  })
})

it('renders the pace strip under the waterfall', async () => {
  vi.mocked(fetchBreakdown).mockResolvedValue(
    breakdownOf(profile2026, {
      pace: [
        {
          key: 'limit_401k_elective',
          label: '401(k) elective deferral',
          annualized: '24560.90',
          // 16 of 24 paydays behind today (spec §2.6's own worked example).
          so_far: '16373.93',
          limit: '24500.00',
          ratio: '1.0025',
          tone: 'over',
        },
      ],
    }),
  )
  renderPage('/paycheck?section=summary')

  expect(await screen.findByRole('region', { name: 'Contribution pace' })).toBeTruthy()
  expect(screen.getByRole('meter')).toBeTruthy()
})

// ── Person-switch stranding regressions (2026-08-28 bug report) ─────────────────────────
// The identical-payload revalidation skip compared the response against the SNAPSHOT
// CACHE instead of the rendered check. Any path that leaves the render diverged from the
// destination key's warm snapshot then stranded the page: a partner 404 nulled the
// waterfall forever, and a warm partner key kept the PREVIOUS person's check on screen.

describe('person switching keeps the rendered check truthful', () => {
  it('publishes the displayed historical profile and clears it immediately when the owner changes', async () => {
    twoEarners()
    renderPage('/paycheck?section=profiles')
    await screen.findByRole('button', { name: 'Show the breakdown for Jan 1, 2025' })
    await waitFor(() => expect(readAssistantView()).toMatchObject({ owner: 1, person: 1, profile: 1 }))
    const historical = deferred<PaycheckBreakdownOut>()
    vi.mocked(fetchBreakdown).mockReturnValueOnce(historical.promise)
    fireEvent.click(screen.getByRole('button', { name: 'Show the breakdown for Jan 1, 2025' }))
    // The current check is still visibly retained until the requested history arrives.
    expect(readAssistantView().profile).toBe(1)
    await act(async () => historical.resolve(breakdown2025))
    expect(screen.getByText('Per-check breakdown — effective Jan 1, 2025')).toBeTruthy()
    expect(readAssistantView()).toMatchObject({ owner: 1, person: 1, profile: 2, profileEffectiveDate: '2025-01-01' })
    const partner = deferred<PaycheckBreakdownOut>()
    vi.mocked(fetchBreakdown).mockReturnValueOnce(partner.promise)
    fireEvent.click(screen.getByRole('button', { name: 'Sam' }))
    expect(readAssistantView()).toMatchObject({ owner: 2, person: 2, profile: null, profileEffectiveDate: null })
    await act(async () => partner.resolve(samBreakdown))
    expect(screen.getByText('Per-check breakdown — effective Mar 1, 2026')).toBeTruthy()
    expect(readAssistantView()).toMatchObject({ owner: 2, person: 2, profile: 3, profileEffectiveDate: '2026-03-01' })
  })

  it('recovers the waterfall after visiting a person with no profile', async () => {
    twoEarners(new ApiError('no paycheck profiles', 404))
    renderPage('/paycheck?section=summary')
    await screen.findByText('Per-check breakdown — effective Jan 1, 2026')

    fireEvent.click(screen.getByRole('button', { name: 'Sam' }))
    // The missing card: there is genuinely nothing to draw for Sam yet.
    await screen.findByText(/no paycheck profiles/)
    expect(screen.queryByText('Per-check breakdown — effective Jan 1, 2026')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Me' }))
    // The revalidation answers with a payload identical to the warm snapshot — the page
    // must still restore the waterfall it nulled for the 404.
    expect(await screen.findByText('Per-check breakdown — effective Jan 1, 2026')).toBeTruthy()
    // The flow card returns with it (the pace strip stays out only because this fixture's
    // `pace` is empty — PacePanel renders nothing for zero rows by design).
    expect(screen.getByText('Where each check goes')).toBeTruthy()
  })

  it('stays still when the switched-to person’s live payload matches the warm cache', async () => {
    twoEarners()
    // Sam has been seen before, and the revalidation answers with exactly what the cache
    // holds — the peeked paint IS the live payload.
    setSnapshot('paycheck:breakdown:current:person:2', samBreakdown)
    renderPage('/paycheck?section=summary')
    await screen.findByText('Per-check breakdown — effective Jan 1, 2026')

    fireEvent.click(screen.getByRole('button', { name: 'Sam' }))
    await screen.findByText('Per-check breakdown — effective Mar 1, 2026')
    await act(async () => {})

    // Nothing changed, so nothing re-arms: the flow's entrance (and with it the monthly
    // count-up, which rides the same `still` flag) stays put (spec §1).
    expect(screen.getByTestId('echart').getAttribute('data-animate')).toBe('false')
  })

  it('never leaves the previous person’s check rendered under a warm snapshot', async () => {
    twoEarners()
    // Sam’s key is already warm (an earlier visit), and the revalidation will answer with
    // a payload identical to it.
    setSnapshot('paycheck:breakdown:current:person:2', samBreakdown)
    renderPage('/paycheck?section=summary')
    await screen.findByText('Per-check breakdown — effective Jan 1, 2026')

    fireEvent.click(screen.getByRole('button', { name: 'Sam' }))
    // Sam’s check, never Me’s under Sam’s chip.
    expect(await screen.findByText('Per-check breakdown — effective Mar 1, 2026')).toBeTruthy()
    expect(screen.queryByText('Per-check breakdown — effective Jan 1, 2026')).toBeNull()
  })
})

describe('PaycheckPage — the Summary tile row (2026-09-25 polish spec §4.5)', () => {
  it('lays one row: household take-home, monthly net, net pay and match per check — no tile in the card', async () => {
    twoEarners()
    renderPage('/paycheck?section=summary')
    await screen.findByText('Household take-home')
    const row = document.querySelector('.kpi-row.paycheck-tiles') as HTMLElement
    await waitFor(() =>
      expect([...row.querySelectorAll('.stat-label-text')].map((label) => label.textContent?.trim())).toEqual([
        'Household take-home', 'Monthly net', 'Net pay per check', 'Employer match per check',
      ]),
    )
    // The page's headline is the biggest figure (TPC-01): the household, not one person's net.
    expect(row.querySelector('.stat-tile-hero .stat-label-text')?.textContent?.trim()).toBe('Household take-home')
    const monthly = screen.getByText('Monthly net').closest('.stat-tile') as HTMLElement
    expect(monthly.querySelector('.stat-delta')?.textContent).toBe('Me · 24 checks a year')
    expect(screen.getByText('Net pay per check').closest('.stat-tile')?.querySelector('.stat-delta')?.textContent).toBe('of $7,872 gross')
    // No box in a box: the breakdown card holds its list and nothing tile-shaped.
    expect(screen.getByText(/^Per-check breakdown/).closest('.card')?.querySelector('.stat-tile')).toBeNull()
  })

  it('makes the monthly net the hero for one person, and names nobody', async () => {
    renderPage('/paycheck?section=summary')
    await netPayLanded()
    const row = document.querySelector('.kpi-row.paycheck-tiles') as HTMLElement
    expect(row.querySelectorAll('.stat-tile')).toHaveLength(3)
    expect(row.querySelector('.stat-tile-hero .stat-label-text')?.textContent?.trim()).toBe('Monthly net')
    expect(screen.getByText('Monthly net').closest('.stat-tile')?.querySelector('.stat-delta')?.textContent).toBe('24 checks a year')
  })

  it('stands the row as ghosts while the check loads, so nothing below moves when it lands (TPC-04)', () => {
    vi.mocked(fetchBreakdown).mockReturnValue(new Promise(() => {}))
    renderPage('/paycheck?section=summary')
    const row = document.querySelector('.kpi-row.paycheck-tiles') as HTMLElement
    const ghosts = row.querySelectorAll('.stat-tile.skeleton-tile')
    expect(ghosts).toHaveLength(3)
    expect(ghosts[0].classList.contains('stat-tile-hero')).toBe(true)
  })
})

// Quiet rows (2026-12-16 secondary tabs UX spec §3): Edit on hover, Delete behind the row's kebab.
describe('PaycheckPage — a profile row’s actions (spec §3.4)', () => {
  const FIRST = 'the profile effective Jan 1, 2025'

  it('puts Edit first and Delete alone in the menu', async () => {
    renderPage('/paycheck?section=profiles')
    const more = await screen.findByRole('button', { name: `More actions for ${FIRST}` })
    const cell = more.closest('td.row-actions') as HTMLElement
    expect([...cell.children].map((child) => child.className)).toEqual(['row-actions-group'])
    const edit = within(cell).getByRole('button', { name: `Edit ${FIRST}` })
    expect(edit.classList.contains('row-action-primary')).toBe(true)
    expect(edit.nextElementSibling).toBe(more)
    const menu = within(cell).getByRole('group', { name: `More actions for ${FIRST}` })
    expect(more.getAttribute('popovertarget')).toBe(menu.id)
    const items = [...menu.querySelectorAll('button')]
    expect(items.map((item) => item.getAttribute('aria-label'))).toEqual([`Delete ${FIRST}`])
    expect(items[0]?.classList.contains('row-action-danger')).toBe(true)
  })

  it('never takes a press on the kebab or inside its menu for choosing the row to compare', async () => {
    renderPage('/paycheck?section=profiles')
    const first = await screen.findByRole('radio', { name: 'Compare profile effective Jan 1, 2025' })
    expect((first as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: `More actions for ${FIRST}` }))
    fireEvent.click(screen.getByRole('group', { name: `More actions for ${FIRST}` }))
    expect((first as HTMLInputElement).checked).toBe(false)
    expect(first.closest('tr')?.hasAttribute('data-compared')).toBe(false)
    // The rest of the row still chooses it.
    fireEvent.click(first.closest('tr')!.querySelector('td.num')!)
    expect((first as HTMLInputElement).checked).toBe(true)
  })

  it('shuts the kebabs while a delete is in flight: the menu cannot open', async () => {
    let finish!: (value: { batchId: string | null }) => void
    vi.mocked(deleteProfile).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    renderPage('/paycheck?section=profiles', { toasts: true })
    const more = await screen.findByRole('button', { name: `More actions for ${FIRST}` })
    expect(more.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Delete the profile effective Jan 1, 2026' }))
    expect(more.getAttribute('aria-disabled')).toBe('true')
    const press = new MouseEvent('click', { bubbles: true, cancelable: true })
    more.dispatchEvent(press)
    expect(press.defaultPrevented).toBe(true)
    await act(async () => finish({ batchId: null }))
    await waitFor(() => expect(more.getAttribute('aria-disabled')).toBeNull())
  })
})
