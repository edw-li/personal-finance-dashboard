import { undoBatch } from '../api/lifecycle'
import { MemoryRouter } from 'react-router-dom'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import { currentYear } from '../utils/months'
import type {
  CompEventOut,
  RsuGrantOut,
  VestDayOut,
  VestingScheduleOut,
  VestOut,
} from '../types/api'
import { clearSnapshots, setSnapshot } from '../api/snapshotCache'
import { DECALS_KEY } from '../components/useChartDecals'
import { hintLabel } from '../components/InfoHint'
import { TC_CHART_LABEL } from '../components/comp/compChartOptions'
import CompPage from './CompPage'
import { compReview } from '../testing/compFixtures'
import { expectInDocumentOrder } from '../testing/domOrder'
import { installRealisticFocus } from '../testing/realisticFocus'
import ToastProvider from '../components/ToastProvider'
import DetailPanelProvider from '../components/details/DetailPanelProvider'

vi.mock('../api/comp', () => ({
  fetchEvents: vi.fn(),
  updateEvent: vi.fn(),
  deleteEvent: vi.fn(),
  previewReview: vi.fn(),
  createReview: vi.fn(),
  fetchFollowUps: vi.fn(),
  fetchVestingSchedule: vi.fn(),
  createRsuGrant: vi.fn(),
  updateRsuGrant: vi.fn(),
  deleteRsuGrant: vi.fn(),
  fetchVestExceptions: vi.fn(),
  createVestException: vi.fn(),
  deleteVestException: vi.fn(),
}))
// echarts needs a real canvas and is NEVER rendered in jsdom (house law). What the
// trajectory actually draws is pinned in src/components/comp/compChartOptions.test.ts; this
// file only asks whether a chart is on screen and which reviews drew it. The async factory + dynamic import keeps the JSX runtime
// out of vi.mock's hoisted scope (TaxesPage.test.tsx's marker).
vi.mock('../components/EChart', async () => {
  const { createElement } = await import('react')
  return {
    default: ({
      option,
      ariaLabel,
      animateEntrance = true,
    }: {
      option: { xAxis?: { data?: unknown[] } }
      ariaLabel?: string
      animateEntrance?: boolean
    }) =>
      createElement('div', {
        'data-testid': 'echart',
        // The house sentence each ChartCard mount carries (F11) — what getByLabelText finds.
        'aria-label': ariaLabel,
        'data-categories': (option.xAxis?.data ?? []).join(','),
        // A cached paint must render still (2026-08-27 spec §1).
        'data-animate': String(animateEntrance),
      }),
  }
})
import {
  createRsuGrant,
  deleteEvent,
  deleteRsuGrant,
  fetchEvents,
  fetchFollowUps,
  fetchVestExceptions,
  fetchVestingSchedule,
  updateEvent,
  updateRsuGrant,
} from '../api/comp'

// --- fixtures ---------------------------------------------------------------------------
// Three invented comp reviews (the repository is public), a year apart. The reviews table's own
// columns, checks and forms are pinned in src/components/comp/CompReviewsPanel.test.tsx against
// richer rows; this file asks only what the PAGE does with the feed. FY31's note is the string
// the tests below wait on — nothing on the grants card carries it.

const REVIEW_FY30 = compReview({
  id: 1,
  label: 'FY30 Focal',
  focal_year: 2029,
  base_effective_date: '2029-03-01',
  current_base: '90000.00',
  new_base: '100000.00',
  unvested_value: '30000.00',
  unvested_equity: '30000.00',
  annual_pay: '100000.00',
  tc_before: '90000.00',
  tc_after: '130000.00',
})

const REVIEW_FY31 = compReview({
  id: 3,
  label: 'FY31 Focal',
  focal_year: 2030,
  base_effective_date: '2030-03-01',
  current_base: '100000.00',
  new_base: '110000.00',
  unvested_value: '40000.00',
  unvested_equity: '40000.00',
  annual_pay: '110000.00',
  notes: 'raise letter',
  tc_before: '100000.00',
  tc_after: '150000.00',
})

// No raise and no equity stated yet: total comp is the base alone.
const REVIEW_FY32 = compReview({
  id: 4,
  label: 'FY32 Focal',
  focal_year: 2031,
  base_effective_date: '2031-03-01',
  current_base: '110000.00',
  annual_pay: '110000.00',
  tc_before: '110000.00',
  tc_after: '110000.00',
})

const EVENTS = [REVIEW_FY30, REVIEW_FY31, REVIEW_FY32]

// The vesting feed is INDEPENDENT of the events feed, and its default here is the empty
// payload: with no grants the schedule card is one sentence and no chart, so every test above
// that counts em dashes or asks for "the" chart still describes the events half alone. The
// vesting tests below install a populated one.
const EMPTY_SCHEDULE: VestingScheduleOut = {
  ticker: null,
  latest_price: null,
  quoted_at: null,
  grants: [],
  vests: [],
  vest_days: [],
  tiles: {
    next_vest: null,
    unvested_shares: 0,
    unvested_value: null,
    vested_this_year_shares: 0,
    vested_this_year_income: null,
  },
  seed_candidates: [],
  drift_warnings: [],
  warnings: [],
}

// Three invented grants: a new-hire grant on the 1-year cliff, vesting in tens, with its award
// ID copied; a focal grant linked to its review, past its grant date with no award ID yet; and a
// special its statement grants on a day still ahead. SCHEDULE carries the first two — the third
// joins only the tests about badges.
const GRANT_NEW_HIRE: RsuGrantOut = {
  id: 11,
  kind: 'new_hire',
  label: 'FY29 new hire',
  focal_year: 2028,
  shares: 800,
  grant_price: '50.1250',
  first_vest_date: '2029-03-21',
  // The STORED strings, at the column's 4dp: an edit reads them as a preset by value
  // ("1-year cliff, then quarterly"), never by comparing text.
  cliff_pct: '0.2500',
  step_pct: '0.0625',
  vest_quantum: 10,
  notes: null,
  grant_date: '2028-03-08',
  grant_value: null,
  award_id: 'NH-1001',
  comp_event_id: null,
  vest_count: 13,
  vested_shares: 300,
  unvested_shares: 500,
  pending: false,
  // No target value stated, so the server's shares × price.
  value_at_grant: '40100.00',
  warnings: [],
}

const GRANT_FOCAL: RsuGrantOut = {
  id: 12,
  kind: 'refresh',
  // The seed chips' own shape ("<review> grant"): its sentences must not say "grant grant".
  label: 'FY31 Focal grant',
  focal_year: 2030,
  shares: 320,
  grant_price: '62.5000',
  first_vest_date: '2030-06-19',
  cliff_pct: '0.0625',
  step_pct: '0.0625',
  vest_quantum: 1,
  notes: 'from the FY31 statement',
  grant_date: '2030-03-13',
  grant_value: '20000.00',
  award_id: null,
  comp_event_id: 3,
  vest_count: 16,
  vested_shares: 40,
  unvested_shares: 280,
  pending: false,
  value_at_grant: '20000.00',
  warnings: [],
}

const GRANT_SPECIAL: RsuGrantOut = {
  id: 13,
  kind: 'special',
  label: 'FY32 Special',
  focal_year: 2031,
  shares: 80,
  grant_price: '75.0000',
  first_vest_date: '2031-06-18',
  cliff_pct: '0.1250',
  step_pct: '0.1250',
  vest_quantum: 1,
  notes: null,
  grant_date: '2031-03-12',
  grant_value: '6000.00',
  award_id: null,
  comp_event_id: 4,
  vest_count: 8,
  vested_shares: 0,
  unvested_shares: 80,
  pending: true,
  value_at_grant: '6000.00',
  warnings: [],
}

const VESTS: VestOut[] = [
  { vest_date: '2029-03-21', grant_id: 11, label: 'FY29 new hire', shares: 200,
    fmv: '48.0000', value: '9600.00', fmv_date: '2029-03-20', is_past: true, moved_from: null },
  // The vest with no bar behind it — the payload's warning below names it.
  { vest_date: '2029-06-20', grant_id: 11, label: 'FY29 new hire', shares: 50,
    fmv: null, value: null, fmv_date: null, is_past: true, moved_from: null },
  { vest_date: '2030-03-20', grant_id: 11, label: 'FY29 new hire', shares: 50,
    fmv: '56.0000', value: '2800.00', fmv_date: '2030-03-19', is_past: true, moved_from: null },
  { vest_date: '2030-09-18', grant_id: 11, label: 'FY29 new hire', shares: 50,
    fmv: null, value: null, fmv_date: null, is_past: false, moved_from: null },
  { vest_date: '2030-09-18', grant_id: 12, label: 'FY31 Focal grant', shares: 20,
    fmv: null, value: null, fmv_date: null, is_past: false, moved_from: null },
]

// VESTS grouped by date, the way the server does it: the shared 2030-09-18 day sums both
// grants' tranches and carries the ESTIMATE at the latest quote (70 x 60.00 = 4200.00).
const VEST_DAYS: VestDayOut[] = [
  { vest_date: '2029-03-21', is_past: true, tranche_count: 1, shares: 200,
    fmv: '48.0000', value: '9600.00', value_is_estimate: false, moved_from: null },
  { vest_date: '2029-06-20', is_past: true, tranche_count: 1, shares: 50,
    fmv: null, value: null, value_is_estimate: false, moved_from: null },
  { vest_date: '2030-03-20', is_past: true, tranche_count: 1, shares: 50,
    fmv: '56.0000', value: '2800.00', value_is_estimate: false, moved_from: null },
  { vest_date: '2030-09-18', is_past: false, tranche_count: 2, shares: 70,
    fmv: '60.0000', value: '4200.00', value_is_estimate: true, moved_from: null },
]

const SCHEDULE: VestingScheduleOut = {
  ticker: 'ACME',
  latest_price: '60.0000',
  quoted_at: '2030-08-21',
  grants: [GRANT_NEW_HIRE, GRANT_FOCAL],
  vests: VESTS,
  vest_days: VEST_DAYS,
  tiles: {
    // 70 shares on the shared day, at 60.00.
    next_vest: { vest_date: '2030-09-18', shares: 70, est_value: '4200.00' },
    unvested_shares: 780,
    unvested_value: '46800.00',
    vested_this_year_shares: 50,
    vested_this_year_income: '2800.00',
  },
  seed_candidates: [
    {
      // The FY30 review states focal RSUs and a conversion price, and no grant links to it.
      comp_event_id: 1,
      review_label: 'FY30 Focal',
      focal_year: 2029,
      label: 'FY30 Focal grant',
      kind: 'refresh',
      // A pre-split statement, already in today's units: its RSUs × the split at 4dp (the chip
      // has to land 3600 in a whole-share box), its price ÷ the split, and the split as the
      // vest rounding.
      shares: '3600.0000',
      grant_price: '6.2500',
      vest_quantum: 10,
      grant_date: '2029-03-14',
      first_vest_date: '2029-06-20',
    },
  ],
  drift_warnings: ['FY31 Focal: its focal grants hold 320 shares; the statement lists 400.'],
  warnings: ['no stored close before 2029-06-20 — that vest is unpriced.'],
}

// The vesting card's hint and the Vested-this-year tile's, as the tests read them back.
const SCHEDULE_HINT =
  "Every vest from your grants — the 3rd Wednesday of March, June and September, and the 2nd Wednesday of December. Past vests at the prior trading day's close (the taxable value), future vests at the latest ACME quote (hatched, marked est.); the dashed rule is today."
const VESTED_THIS_YEAR_HINT =
  "This year's vests, each valued at the prior trading day's close — the taxable value. The priced subset only."

// The grants card's title hint, whole (2026-12-08 manage tabs redesign spec §1.5): its own two
// sentences, then the rules paragraph's others — after them, so the button keeps its name.
const GRANTS_HINT =
  "Grant parameters only — the schedule is computed. Dashboard-only: workbook imports never touch grants. Each grant carries its own vesting — the first vest's share, then every later quarter's — and its kind only says what it is. Vest rounding is the broker's per-vest share multiple: 1 for single shares, the split factor for a grant made before a stock split (each vest floors to it; the final vest trues up). A grant linked to a comp review feeds that review's checks."

// --- helpers --------------------------------------------------------------------------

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

/**
 * The stat tile a label names — the figures inside it are read scoped to it. Scoped to the
 * kpi-row first: "Unvested" is also a COLUMN of the grants table on the same page.
 */
const tile = (label: string) =>
  within(document.querySelector('.kpi-row') as HTMLElement)
    .getByText(label)
    .closest('.stat-tile') as HTMLElement

/** The grants table alone — the form's own <option>s carry the same kind words. */
const grantsTable = () =>
  screen.getByText('RSU grants').closest('.card')?.querySelector('table') as HTMLElement

/** One grant's row, found by its Edit action: a grant's label is also the seed chips' and the
 *  drift note's words on the same card. `name` is the grant as its sentences say it. */
const grantRow = (name: string) =>
  screen.getByRole('button', { name: `Edit the ${name}` }).closest('tr') as HTMLElement

/** The grants card itself. */
const grantsCard = () => screen.getByText('RSU grants').closest('.card') as HTMLElement

/** The grant form and its "+ New grant" slot. Role queries skip a hidden subtree, so the form is
 *  found through its Label box and the slot with `hidden: true`; open is `form.hidden === false`. */
const grantForm = () => document.getElementById('grant-label')?.closest('form') as HTMLFormElement
const grantSlot = () =>
  within(grantsCard()).getByRole('button', { name: /^\+ New grant/, hidden: true }) as HTMLButtonElement

/** Open the grant inset from its slot, and say it is open: a label query finds a box in a hidden
 *  form, so a test that types must not take the typing as proof (2026-12-08 spec §4). */
function openGrantForm() {
  fireEvent.click(grantSlot())
  expect(grantForm().hidden).toBe(false)
}

/** The four boxes a grant cannot be saved without; every other box keeps its default. */
function fillNewGrant() {
  type('Label', 'FY33 Focal grant')
  type('Shares', '240')
  type('Price at grant', '80.0000')
  type('First vest', '2032-06-16')
}

vi.mock('../api/lifecycle', () => ({ undoBatch: vi.fn().mockResolvedValue({}) }))

const confirmSpy = vi.spyOn(window, 'confirm')

it('focuses a newly created grant after its schedule reloads', async () => {
  vi.mocked(fetchVestingSchedule).mockResolvedValueOnce(EMPTY_SCHEDULE).mockResolvedValueOnce(SCHEDULE)
  render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
  await screen.findByText('No grants yet.')
  // No grant yet, and the form still waits behind its slot (2026-12-09 dialog surfaces D10).
  expect(grantForm().hidden).toBe(true)
  openGrantForm()
  fillNewGrant()
  fireEvent.click(screen.getByRole('button', { name: 'Add grant' }))
  const edit = await screen.findByRole('button', { name: 'Edit the FY29 new hire grant' })
  // The add's save closes its dialog (D15); the saved row is the confirmation.
  await waitFor(() => expect(document.activeElement).toBe(edit))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(edit.closest('tr')?.hasAttribute('data-flash')).toBe(true)
})

it.each([
  ['Shares', '1.5'],
  ['Price at grant', '0'],
  ['Target value', '-5'],
  ['Grant focal year', '1800'],
  ['Vest rounding', '0'],
])(
  'focuses the named invalid grant field: %s', async (label, value) => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('No grants yet.')
    // No grant yet: the slot opens the form (2026-12-09 dialog surfaces D10).
    openGrantForm()
    fillNewGrant()
    type(label, value)
    const add = screen.getByRole('button', { name: 'Add grant' })
    add.focus()
    fireEvent.click(add)
    await waitFor(() => expect(document.activeElement).toBe(field(label)))
    expect(createRsuGrant).not.toHaveBeenCalled()
  },
)

// Browser focus rules (2026-12-09 dialog surfaces, review decision I7): a form parked out of the page,
// or the page under an open dialog, refuses the caret here as it does in a browser.
let restoreFocus: () => void = () => {}

beforeEach(() => {
  restoreFocus = installRealisticFocus()
  clearSnapshots()
  // Appearance (theme, Chart patterns) and the persisted legends ride localStorage — a
  // leak from one test would redraw the next one (NetWorthPage.test.tsx hygiene).
  localStorage.clear()
  vi.mocked(fetchEvents).mockResolvedValue(EVENTS)
  vi.mocked(updateEvent).mockResolvedValue(REVIEW_FY31)
  vi.mocked(deleteEvent).mockResolvedValue({ batchId: 'event-batch' })
  vi.mocked(fetchVestingSchedule).mockResolvedValue(EMPTY_SCHEDULE)
  // The reviews card's next-steps strip reads its own payload; nothing left to do keeps it empty.
  vi.mocked(fetchFollowUps).mockResolvedValue({ paycheck: null, espp_periods: [], tax_year: null })
  vi.mocked(createRsuGrant).mockResolvedValue(GRANT_NEW_HIRE)
  vi.mocked(updateRsuGrant).mockResolvedValue(GRANT_NEW_HIRE)
  vi.mocked(deleteRsuGrant).mockResolvedValue({ batchId: 'grant-batch' })
  // The exceptions card loads its own list; none keeps it to its one sentence.
  vi.mocked(fetchVestExceptions).mockResolvedValue([])
  confirmSpy.mockReturnValue(true)
})

afterEach(() => {
  cleanup()
  restoreFocus()
  vi.clearAllMocks()
})

describe('CompPage — comp reviews', () => {
  it('keeps the latest statement separate from upcoming vest estimates and opens their schedule', async () => {
    vi.mocked(fetchEvents).mockResolvedValue([...EVENTS].reverse())
    vi.mocked(fetchVestingSchedule).mockResolvedValue(SCHEDULE)
    render(<MemoryRouter initialEntries={['/comp?section=summary']}><CompPage /></MemoryRouter>)

    const highlights = await screen.findByLabelText('Review and vesting highlights')
    expect(await within(highlights).findByText('FY32 Focal · Mar 1, 2031')).toBeTruthy()
    expect(within(highlights).getByText('Unvested equity').nextElementSibling?.textContent).toBe('—')
    expect(await within(highlights).findByText('Sep 18, 2030 · 70 sh')).toBeTruthy()
    expect(within(highlights).getByText('Est. $4,200')).toBeTruthy()
    fireEvent.click(within(highlights).getByRole('button', { name: 'View vesting schedule' }))
    expect(await screen.findByText('Vesting schedule')).toBeTruthy()
  })

  it('draws one bar per review the server sent, by effective month, under its own label', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=summary']}><CompPage /></MemoryRouter>)

    const chart = await screen.findByTestId('echart')
    expect(chart.getAttribute('data-categories')).toBe('Mar 2029,Mar 2030,Mar 2031')
    // TC here is a proxy (the sheet has no TC column), and the heading is where that is
    // said — Plan 5 §Task 9 names this exact sentence.
    expect(screen.getByText('Base + unvested equity value')).toBeTruthy()
  })

  it('offers an empty state instead of a chart when there are no reviews', async () => {
    vi.mocked(fetchEvents).mockResolvedValue([])
    render(<MemoryRouter initialEntries={['/comp?section=summary']}><CompPage /></MemoryRouter>)

    expect(await screen.findByText('No comp reviews yet — record one in Manage.')).toBeTruthy()
    expect(screen.queryByTestId('echart')).toBeNull()
  })

  it('offers a Manage door under an empty trajectory, and it switches the view', async () => {
    vi.mocked(fetchEvents).mockResolvedValue([])
    render(<MemoryRouter initialEntries={['/comp?section=summary']}><CompPage /></MemoryRouter>)
    await screen.findByText('No comp reviews yet — record one in Manage.')
    fireEvent.click(screen.getByRole('button', { name: 'Record a comp review in Manage' }))
    expect(await screen.findByRole('heading', { name: 'Comp reviews' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Manage' }).getAttribute('aria-selected')).toBe('true')
  })
})

describe('CompPage — loading', () => {
  it('offers a retry when the first load fails, with no stale cue behind it', async () => {
    vi.mocked(fetchEvents).mockRejectedValueOnce(new ApiError('comp unavailable', 503))
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)

    expect(await screen.findByText("Couldn't load the comp reviews — the server had a problem (HTTP 503)")).toBeTruthy()
    // One banner for the page needs no disambiguating label (motion spec §9).
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('raise letter')).toBeTruthy()
    expect(screen.queryByText("Couldn't load the comp reviews — the server had a problem (HTTP 503)")).toBeNull()
  })

  it('keeps the table (and a half-typed edit) when a RELOAD fails, and says so', async () => {
    vi.mocked(fetchEvents)
      .mockResolvedValueOnce(EVENTS)
      // The delete's reload: the list without FY32.
      .mockResolvedValueOnce([REVIEW_FY30, REVIEW_FY31])
      // The Undo's reload, under the edit's dialog.
      .mockRejectedValueOnce(new ApiError('comp unavailable', 503))
    // The app's order (App.tsx): the toasts outside the dialog layer's provider, the page inside it.
    render(<ToastProvider><MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter></ToastProvider>)
    await screen.findByText('raise letter')

    // A reload that lands while an edit's dialog is up, the way one can start there: a review is
    // deleted with no dialog open, an edit opens, and the delete's Undo is pressed on its toast,
    // which sits outside the page the dialog makes inert (2026-12-09 dialog surfaces spec §2.2).
    fireEvent.click(screen.getByRole('button', { name: 'Delete the FY32 Focal review' }))
    await screen.findByText('Deleted the comp review "FY32 Focal" — its grants stay')
    const edit = screen.getByRole('button', { name: 'Edit the FY31 Focal review' })
    // The delete holds the panel until its toast is up; the Edit takes a press again after it.
    await waitFor(() => expect(edit.hasAttribute('inert')).toBe(false))
    fireEvent.click(edit)
    type('Review notes', 'half-typed edit')
    const undo = screen.getByRole('button', { name: 'Undo' })
    expect(edit.closest('[inert]')).not.toBeNull()
    expect(undo.closest('[inert]')).toBeNull()
    fireEvent.click(undo)
    await waitFor(() => expect(vi.mocked(fetchEvents)).toHaveBeenCalledTimes(3))
    expect(undoBatch).toHaveBeenCalledWith('event-batch')

    expect(
      await screen.findByText(
        "Couldn't load the comp reviews — the server had a problem (HTTP 503). Showing earlier data for the comp reviews.",
      ),
    ).toBeTruthy()
    expect(screen.getByText('raise letter')).toBeTruthy()
    expect(field('Review notes').value).toBe('half-typed edit')
  })

  it('dims the chart card as well as the table while a reload is in flight', async () => {
    const slow = deferred<CompEventOut[]>()
    vi.mocked(fetchEvents).mockResolvedValueOnce(EVENTS).mockReturnValueOnce(slow.promise)
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('raise letter')

    fireEvent.click(screen.getByRole('button', { name: 'Delete the FY32 Focal review' }))
    await waitFor(() => expect(vi.mocked(fetchEvents)).toHaveBeenCalledTimes(2))

    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    // The chart is drawn from the same payload the table is, so it goes dim with it: a
    // bright chart over a table that says it may be stale is the one figure the eye is on
    // claiming to be current.
    await waitFor(() =>
      expect(screen.getByTestId('echart').closest('.loading-dim')?.className).toContain(
        'is-loading',
      ),
    )

    await act(async () => {
      slow.resolve(EVENTS)
    })
    expect(screen.getByTestId('echart').closest('.loading-dim')?.className).not.toContain(
      'is-loading',
    )
  })

  it('keeps review actions quiet until the changed list has arrived', async () => {
    const slow = deferred<CompEventOut[]>()
    vi.mocked(fetchEvents).mockResolvedValueOnce(EVENTS).mockReturnValueOnce(slow.promise)
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('raise letter')
    fireEvent.click(screen.getByRole('button', { name: 'Delete the FY30 Focal review' }))
    await waitFor(() => expect(fetchEvents).toHaveBeenCalledTimes(2))
    const remove = screen.getByRole('button', { name: 'Delete the FY32 Focal review' })
    expect(remove.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(remove)
    expect(deleteEvent).toHaveBeenCalledTimes(1)
    await act(async () => slow.resolve([REVIEW_FY31, REVIEW_FY32]))
    await waitFor(() => expect(remove.getAttribute('aria-disabled')).not.toBe('true'))
  })
})

describe('CompPage — vesting schedule', () => {
  beforeEach(() => {
    vi.mocked(fetchVestingSchedule).mockResolvedValue(SCHEDULE)
  })

  it('renders the three tiles from the server’s own strings, nothing re-derived', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=vesting']}><CompPage /></MemoryRouter>)
    await screen.findByText('Vesting schedule')

    // The tile's value is the next vest DATE and its delta the shares and the estimate the
    // server priced them at — none of the three is multiplied out here.
    expect(within(tile('Next vest')).getByText('Sep 18, 2030')).toBeTruthy()
    expect(tile('Next vest').querySelector('.stat-delta')?.textContent).toBe('70 sh · $4,200')
    expect(within(tile('Unvested')).getByText('780 sh')).toBeTruthy()
    expect(within(tile('Unvested')).getByText('$46,800')).toBeTruthy()
    expect(within(tile('Vested this year')).getByText('50 sh')).toBeTruthy()
    expect(within(tile('Vested this year')).getByText('$2,800')).toBeTruthy()
    // The quote the future half of the card was priced against, said once.
    expect(screen.getByText('ACME · $60.00 · as of Aug 21, 2030')).toBeTruthy()
  })

  it('leaves a tile’s delta off entirely when the server could not price it', async () => {
    vi.mocked(fetchVestingSchedule).mockResolvedValue({
      ...SCHEDULE,
      tiles: { ...SCHEDULE.tiles, vested_this_year_income: null },
    })
    render(<MemoryRouter initialEntries={['/comp?section=vesting']}><CompPage /></MemoryRouter>)
    await screen.findByText('Vesting schedule')

    // The shares still vested; only their value is unknown. An em dash under the count would
    // read as "worth nothing", which is the one thing the null does NOT say.
    expect(within(tile('Vested this year')).getByText('50 sh')).toBeTruthy()
    expect(within(tile('Vested this year')).queryByText('—')).toBeNull()
  })

  it('keeps the vest tiles off Manage and above the chart on Summary (2026-09-13 polish spec §12)', async () => {
    vi.mocked(fetchVestingSchedule).mockResolvedValue(SCHEDULE)
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByRole('heading', { name: 'Comp reviews' })
    // The tiles have no bearing on the two forms, so Manage does not draw the strip.
    expect(screen.queryByText('Next vest')).toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    const nextVest = await screen.findByText('Next vest')
    expectInDocumentOrder(nextVest, screen.getByText('Base + unvested equity value'))
  })

  it('mounts the TC trajectory and the vesting calendar through ChartCard', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=summary']}><CompPage /></MemoryRouter>)
    // Await the CHARTS, not the card title: the header (and TC_CHART_LABEL with it) is up
    // while the body is still the card's own “Loading…” status, so awaiting the title raced
    // both feeds — green alone, red once the full suite loaded the box (2026-09-04). The two
    // charts come from two different fetches, so each is awaited on its own name.
    expect(await screen.findByLabelText(/Stacked bar chart of base salary and the stated unvested equity value per comp review/)).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Vesting' }))
    expect(await screen.findByLabelText(/Stacked bar chart of vest value per vest date/)).toBeTruthy()
    expect(screen.getByText(TC_CHART_LABEL)).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Export total-comp', hidden: true })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Export vesting-calendar' })).toBeTruthy()
    // The strip's unvested half is the SERVER's tile figure verbatim — the same $46,800.00
    // the tile above prints. Re-deriving it from the quote here would disagree with that tile
    // the moment a vest crossed midnight on the server's clock but not the browser's.
    expect(screen.getByText(/Vested \$[\d,.]+ · Unvested \$46,800\.00 \(est\.\)/)).toBeTruthy()
    expect(screen.getByText('Hatched = at today’s quote')).toBeTruthy()
  })

  it('fades the estimates — and renames the footnote — when Chart patterns are on', async () => {
    // Appearance › Chart patterns textures EVERY bar, so a hatch on the estimates would be a
    // hatch on a hatch (tools/probes/charts-c5 panel A2). The footnote has to name the mark
    // the eye can actually find, so it switches with the setting.
    localStorage.setItem(DECALS_KEY, 'on')
    render(<MemoryRouter initialEntries={['/comp?section=vesting']}><CompPage /></MemoryRouter>)
    await screen.findByText('Vesting schedule')

    expect(screen.getByText('Faded = at today’s quote')).toBeTruthy()
    expect(screen.queryByText('Hatched = at today’s quote')).toBeNull()
  })

  it('keeps the trajectory and vest calendar data across their task views', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=vesting']}><CompPage /></MemoryRouter>)
    await screen.findByText('Vesting schedule')

    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    await screen.findByLabelText(/Stacked bar chart of base salary/)
    fireEvent.click(screen.getByRole('tab', { name: 'Vesting' }))
    const charts = await screen.findAllByTestId('echart')
    expect(charts).toHaveLength(2)
    // The trajectory is unchanged and still first — the vesting calendar is the second card.
    expect(charts[0].getAttribute('data-categories')).toBe('Mar 2029,Mar 2030,Mar 2031')
    const dates = charts[1].getAttribute('data-categories') ?? ''
    expect(dates).toContain('Mar 21, 2029')
    // Five tranches, four distinct days: the last two share one bar.
    expect(dates).toContain('Sep 18, 2030')
    expect(dates.split(/,(?=[A-Z])/)).toHaveLength(4)
  })

  it('says when the company vests and what a past vest is valued at', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=vesting']}><CompPage /></MemoryRouter>)
    await screen.findByText('Vesting schedule')

    // December's vest day is the 2nd Wednesday, and a vest's taxable value is the PRIOR trading
    // day's close (2026-12-06 spec §2.1, §2.5) — said on the card, the table and the tile alike.
    fireEvent.click(screen.getByRole('button', { name: hintLabel(SCHEDULE_HINT) }))
    expect(screen.getByRole('tooltip').textContent).toBe(SCHEDULE_HINT)
    expect(screen.getByText(/past days at the prior trading day's close/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: hintLabel(VESTED_THIS_YEAR_HINT) }))
    expect(screen.getAllByRole('tooltip').map((tip) => tip.textContent)).toContain(VESTED_THIS_YEAR_HINT)
  })

  it('marks a day a vest-date exception moved, with the grid day it left', async () => {
    // The company moved its 2030-03-20 vest day to the 19th: the server dates the day by when it
    // really vested, and says where it came from.
    const moved = (vest_date: string) =>
      vest_date === '2030-03-20' ? { vest_date: '2030-03-19', moved_from: '2030-03-20' } : {}
    vi.mocked(fetchVestingSchedule).mockResolvedValue({
      ...SCHEDULE,
      vests: VESTS.map((vest) => ({ ...vest, ...moved(vest.vest_date) })),
      vest_days: VEST_DAYS.map((day) => ({ ...day, ...moved(day.vest_date) })),
    })
    render(<MemoryRouter initialEntries={['/comp?section=vesting']}><CompPage /></MemoryRouter>)
    await screen.findByText('Vesting schedule')

    fireEvent.click(screen.getByRole('button', { name: 'All' }))
    const row = screen.getByRole('button', { name: 'Toggle the Mar 19, 2030 tranches' }).closest('tr')!
    expect(within(row).getByText('moved from Mar 20, 2030')).toBeTruthy()
    // Only the day that moved says so.
    expect(screen.getAllByText(/^moved from/)).toHaveLength(1)
  })

  it('names the close a past tranche was valued at', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=vesting']}><CompPage /></MemoryRouter>)
    await screen.findByText('Vesting schedule')
    fireEvent.click(screen.getByRole('button', { name: 'All' }))

    fireEvent.click(screen.getByRole('button', { name: 'Toggle the Mar 21, 2029 tranches' }))
    const price = document.querySelector('tr.vest-tranche td:nth-child(4)') as HTMLElement
    expect(price.textContent).toBe('$48.00')
    // The prior trading day's close — the date the value is, so "48.00" is never read as the
    // vest day's own price.
    expect(price.getAttribute('title')).toBe('Mar 20, 2029 close')

    // A future tranche is valued at the quote, which is no one day's close.
    fireEvent.click(screen.getByRole('button', { name: 'Toggle the Sep 18, 2030 tranches' }))
    const future = document.querySelector('tr.vest-tranche td:nth-child(4)') as HTMLElement
    expect(future.hasAttribute('title')).toBe(false)
  })

  it('groups the table one row per date, badges the next day, and scrolls', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=vesting']}><CompPage /></MemoryRouter>)
    await screen.findByText('Vesting schedule')

    expect(screen.getByRole('button', { name: 'Upcoming (1)' }).getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelectorAll('tr.vest-past')).toHaveLength(0)
    const detail = screen.getByRole('complementary', { name: 'Grants on selected date' })
    expect(within(detail).getByText('FY31 Focal grant')).toBeTruthy()
    expect(within(detail).getByText('FY29 new hire')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'All' }))
    // Four day rows for five tranches (the 2030-09-18 day merges two grants), collapsed by
    // default: no per-grant rows until a date is opened.
    expect(document.querySelectorAll('tr.vest-tranche')).toHaveLength(0)
    // One badge, on the first day that has not happened yet.
    expect(screen.getAllByText('next')).toHaveLength(1)
    // Three past day rows recede.
    expect(document.querySelectorAll('tr.vest-past')).toHaveLength(3)
    // The future day carries the SERVER's estimate at the quote, marked as one in both money
    // cells — 70 x 60.00, computed server-side, never multiplied out here.
    expect(screen.getAllByText('est.')).toHaveLength(2)
    expect(within(screen.getByRole('region', { name: 'Vests by date' })).getByText('$4,200.00')).toBeTruthy()
    // A past day's value is its own close x its summed shares, verbatim.
    expect(within(screen.getByRole('region', { name: 'Vests by date' })).getByText('$9,600.00')).toBeTruthy()
    // The scroller that keeps a decade of quarters from swallowing the page (2026-08-21).
    expect(document.querySelector('.vest-scroll')).toBeTruthy()
  })

  it('expands one date at a time and folds it on a second click', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=vesting']}><CompPage /></MemoryRouter>)
    await screen.findByText('Vesting schedule')
    const trancheLabels = () =>
      Array.from(document.querySelectorAll('td.vest-tranche-label')).map((el) => el.textContent)

    fireEvent.click(screen.getByRole('button', { name: 'All' }))
    // Opening the shared day reveals its per-grant tranches, in the feed's order — and the
    // toggle says so to the keyboard (aria-expanded flips with the rows).
    const sharedToggle = screen.getByRole('button', { name: 'Toggle the Sep 18, 2030 tranches' })
    expect(sharedToggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(sharedToggle)
    expect(sharedToggle.getAttribute('aria-expanded')).toBe('true')
    expect(trancheLabels()).toEqual(['FY29 new hire', 'FY31 Focal grant'])
    // A future tranche row shows the quote as an estimate and leaves its value to the day
    // row above (the server computed that one; this one would be client math).
    expect(document.querySelectorAll('tr.vest-tranche')).toHaveLength(2)

    // Opening another date FOLDS the first — one expansion at a time, the user's own design.
    fireEvent.click(screen.getByRole('button', { name: 'Toggle the Mar 21, 2029 tranches' }))
    expect(trancheLabels()).toEqual(['FY29 new hire'])

    // Re-clicking the open date folds it back to the summary rows alone.
    fireEvent.click(screen.getByRole('button', { name: 'Toggle the Mar 21, 2029 tranches' }))
    expect(trancheLabels()).toEqual([])
  })

  it('keeps comp records in Manage and preserves a draft through Vesting', async () => {
    render(<MemoryRouter initialEntries={['/comp']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByLabelText(/Stacked bar chart of base salary/)
    expect(screen.queryByRole('heading', { name: 'Comp reviews' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Manage' }))
    await screen.findByRole('heading', { name: 'Comp reviews' })
    // The forms open in dialogs now (2026-12-09 dialog surfaces spec §4 #3), and the tabs sit under
    // the scrim while one is up: a draft goes through Vesting kept behind its trigger, the statement
    // form's draft living in the reviews card. An edit's own draft never could: closing an edit drops
    // it, as its Cancel always did.
    const trigger = () => screen.getByRole('button', { name: /^Record a comp review/ })
    fireEvent.click(trigger())
    type('Review notes', 'draft comp change')
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Record a comp review' })).getByRole('button', { name: 'Close' }))
    expect(trigger().textContent).toBe('Record a comp review · draft kept')
    fireEvent.click(screen.getByRole('tab', { name: 'Vesting' }))
    await screen.findByRole('heading', { name: 'Vesting schedule' })
    fireEvent.click(screen.getByRole('tab', { name: 'Manage' }))
    expect(trigger().textContent).toBe('Record a comp review · draft kept')
    fireEvent.click(trigger())
    expect(field('Review notes').value).toBe('draft comp change')
  })

  it('groups repeated missing prices, keeps other warnings visible and preserves unknown values', async () => {
    const price = 'vest on 2029-06-20 has no stored price — value unknown'
    vi.mocked(fetchVestingSchedule).mockResolvedValue({
      ...SCHEDULE,
      warnings: [price, 'Grant needs attention', price.replace('2029', '2028')],
    })
    render(<MemoryRouter initialEntries={['/comp?section=vesting']}><CompPage /></MemoryRouter>)
    await screen.findByText('Vesting schedule')
    expect(screen.getByText('Grant needs attention').closest('details')).toBeNull()
    expect(screen.getByText(/2 vest dates have no stored price/)).toBeTruthy()
    expect(screen.getByText(price).closest('details')?.open).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Past (3)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Toggle the Jun 20, 2029 tranches' }))
    const detail = screen.getByRole('complementary', { name: 'Grants on selected date' })
    expect(detail.textContent).toContain('Value unknown')
    expect(detail.textContent).not.toContain('$0.00')
  })

  it('renders the drift warnings and the payload’s own warnings', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=vesting']}><CompPage /></MemoryRouter>)
    await screen.findByText('Vesting schedule')

    expect(
      screen.getByText('FY31 Focal: its focal grants hold 320 shares; the statement lists 400.'),
    ).toBeTruthy()
    expect(screen.getByText('no stored close before 2029-06-20 — that vest is unpriced.')).toBeTruthy()
  })

  it('offers the empty state, and its warnings, when there are no grants', async () => {
    vi.mocked(fetchVestingSchedule).mockResolvedValue({
      ...EMPTY_SCHEDULE,
      // A grant too broken to schedule is dropped from `grants` with a warning naming it —
      // the empty state is exactly where that sentence is the only evidence it exists.
      warnings: ['FY29 new hire: stored grant cannot be scheduled — cliff_pct out of range'],
    })
    render(<MemoryRouter initialEntries={['/comp?section=vesting']}><CompPage /></MemoryRouter>)

    expect(
      await screen.findByText('No grants yet — add one in Manage to see the schedule.'),
    ).toBeTruthy()
    expect(
      screen.getByText('FY29 new hire: stored grant cannot be scheduled — cliff_pct out of range'),
    ).toBeTruthy()
    // No tiles and no calendar with nothing to put in them — the trajectory alone is left.
    // The page-top strip is gated on the same zero grants (2026-08-31 audit): the panel's
    // empty state carries the message, so nothing renders above it.
    expect(document.querySelector('.kpi-row')).toBeNull()
    expect(screen.queryAllByTestId('echart')).toHaveLength(0)
  })

  it('renders the grants table with the server’s computed split and the statement facts', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    const table = within(grantsTable())
    expect(table.getByText('$50.13')).toBeTruthy() // grant price, 4dp rendered as money
    expect(table.getByText('300')).toBeTruthy() // vested_shares — the server's, on its day
    expect(table.getByText('500')).toBeTruthy() // unvested_shares
    expect(table.getByText('from the FY31 statement')).toBeTruthy()
    // Granted: the grant date, then the value at grant — the statement's target value where it
    // gave one, else shares × price — both the server's.
    expect(table.getByText('Mar 8, 2028')).toBeTruthy()
    expect(table.getByText('· $40,100')).toBeTruthy()
    expect(table.getByText('· $20,000')).toBeTruthy()
    // The broker's award ID, once copied.
    expect(table.getByText('NH-1001')).toBeTruthy()
    // The tens wear a marker in the shares cell; the single-share grant doesn't.
    expect(table.getByText('×10')).toBeTruthy()
    expect(table.queryByText('×1')).toBeNull()
  })

  it('names the grants card’s form, so its boxes are told apart from the statement form’s', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()
    const form = screen.getByRole('form', { name: 'RSU grants' })
    expect(form).toBe(grantForm())
    expect(within(form).getByLabelText('Label')).toBeTruthy()
    expect(within(form).getByRole('button', { name: 'Add grant' })).toBeTruthy()
  })

  it('keeps the vest-date exceptions under the grants, in Manage', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    const none = await screen.findByText(
      'None — every vest follows the company grid: the 3rd Wednesday of March, June and September, and the 2nd Wednesday of December.',
    )
    expectInDocumentOrder(screen.getByText('RSU grants'), none)
    expect(vi.mocked(fetchVestExceptions)).toHaveBeenCalledTimes(1)
  })

  it('keeps the vest-date exceptions when the schedule fails to load — they are their own list', async () => {
    vi.mocked(fetchVestingSchedule).mockRejectedValueOnce(new ApiError('vesting unavailable', 503))
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    expect(
      await screen.findByText("Couldn't load the vesting schedule — the server had a problem (HTTP 503)"),
    ).toBeTruthy()
    expect(
      await screen.findByText(
        'None — every vest follows the company grid: the 3rd Wednesday of March, June and September, and the 2nd Wednesday of December.',
      ),
    ).toBeTruthy()
    // The grants card is the schedule's, so it waits for the Retry; the exceptions card is not.
    // Not merely hidden: the card, and so its form, is not mounted at all.
    expect(document.getElementById('grant-label')).toBeNull()
  })

  it('offers a Manage door under an empty schedule, and it switches the view', async () => {
    vi.mocked(fetchVestingSchedule).mockResolvedValue(EMPTY_SCHEDULE)
    render(<MemoryRouter initialEntries={['/comp?section=vesting']}><CompPage /></MemoryRouter>)
    await screen.findByText('No grants yet — add one in Manage to see the schedule.')
    fireEvent.click(screen.getByRole('button', { name: 'Add a grant in Manage' }))
    expect(await screen.findByText('RSU grants')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Manage' }).getAttribute('aria-selected')).toBe('true')
  })
})

describe('CompPage — RSU grant writes', () => {
  beforeEach(() => {
    vi.mocked(fetchVestingSchedule).mockResolvedValue(SCHEDULE)
  })

  it('names each kind, and badges a pending grant and one whose award ID is still to copy', async () => {
    vi.mocked(fetchVestingSchedule).mockResolvedValue({
      ...SCHEDULE,
      grants: [GRANT_NEW_HIRE, GRANT_FOCAL, GRANT_SPECIAL],
    })
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    // The statements' words for the three kinds — "refresh" is only the stored value.
    const table = within(grantsTable())
    expect(table.getByText('New hire')).toBeTruthy()
    expect(table.getByText('Focal')).toBeTruthy()
    expect(table.getByText('Special')).toBeTruthy()

    // Granted by its statement on a day still ahead: in the schedule already, at the broker not
    // yet — so there is no award ID to copy, and no badge asking for one.
    const special = within(grantRow('FY32 Special grant'))
    expect(special.getByText('Pending')).toBeTruthy()
    expect(special.queryByText('Add award ID')).toBeNull()

    // Granted, and still without the broker's award ID: the badge says what to copy, and where from.
    const focal = within(grantRow('FY31 Focal grant'))
    expect(focal.getByText('Add award ID').getAttribute('title')).toBe(
      'Copy the award ID from your broker once the grant appears there',
    )
    expect(focal.queryByText('Pending')).toBeNull()

    // Copied already: neither badge.
    const newHire = within(grantRow('FY29 new hire grant'))
    expect(newHire.queryByText('Add award ID')).toBeNull()
    expect(newHire.queryByText('Pending')).toBeNull()
  })

  it('says on its row why the vest engine refuses a stored grant, beside the zero shares it lists', async () => {
    // Invented sentence: the server's words, shown verbatim.
    const REFUSAL = 'The vest engine cannot schedule this grant: its cliff and step pass 100% before its last vest.'
    const refused: RsuGrantOut = {
      ...GRANT_SPECIAL,
      pending: false,
      vest_count: 0,
      vested_shares: 0,
      unvested_shares: 0,
      warnings: [REFUSAL],
    }
    vi.mocked(fetchVestingSchedule).mockResolvedValue({ ...SCHEDULE, grants: [GRANT_NEW_HIRE, refused] })
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    expect(within(grantRow('FY32 Special grant')).getByText(REFUSAL)).toBeTruthy()
    // A grant the engine schedules carries no sentence at all.
    expect(within(grantRow('FY29 new hire grant')).queryByText(/cannot schedule/)).toBeNull()
  })

  it('prefills the form from a seed chip — its review link and vest rounding too — and saves nothing', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    fireEvent.click(screen.getByRole('button', { name: 'Add FY30 Focal grant — 3,600 sh @ $6.25' }))
    // The chip opens the closed form first (spec §1.6), and the caret lands where Edit's does.
    expect(grantForm().hidden).toBe(false)
    await waitFor(() => expect(document.activeElement).toBe(field('Label')))

    expect(field('Label').value).toBe('FY30 Focal grant')
    expect(field('Kind').value).toBe('refresh')
    // The review the offer came from: the grant saves linked to it, and its checks then read it.
    expect(field('Review').value).toBe('1')
    expect(field('Grant focal year').value).toBe('2029')
    expect(field('Grant date').value).toBe('2029-03-14')
    // "3600.0000" arrives at 4dp and the column behind the box is whole shares.
    expect(field('Shares').value).toBe('3600')
    // The chip writes the seed's own 4dp string, and the box is kind="plain" (Numeric(14,4)
    // — a money echo would show "$6.25" over it), so all four decimals stand.
    expect(field('Price at grant').value).toBe('6.2500')
    expect(field('Vesting').value).toBe('quarterly_4y')
    expect(field('First vest').value).toBe('2029-06-20')
    // A pre-split grant vests in whole pre-split shares: the split is its rounding.
    expect(field('Vest rounding').value).toBe('10')
    // An offer, not a write: the grant it becomes is the vesting truth for years afterwards.
    expect(vi.mocked(createRsuGrant)).not.toHaveBeenCalled()
  })

  it('sends the full row on create: its own vesting, the statement facts and the review link', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()

    fillNewGrant()
    type('Review', '3')
    type('Grant date', '2032-03-10')
    type('Target value', '19200')
    type('Award ID', 'AW-2041')
    fireEvent.click(screen.getByRole('button', { name: 'Add grant' }))

    await waitFor(() => expect(vi.mocked(createRsuGrant)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createRsuGrant).mock.calls[0][0]).toEqual({
      // A new grant opens as a focal grant on the statements' common shape.
      kind: 'refresh',
      label: 'FY33 Focal grant',
      focal_year: null,
      shares: 240,
      grant_price: '80.0000',
      first_vest_date: '2032-06-16',
      cliff_pct: '0.0625',
      step_pct: '0.0625',
      // The rounding box defaults to single shares; a pre-split grant's split is typed in.
      vest_quantum: 1,
      notes: null,
      grant_date: '2032-03-10',
      grant_value: '19200',
      award_id: 'AW-2041',
      comp_event_id: 3,
    })
    // A grant write moves the reviews too — a review's equity and its checks are computed from
    // the grants linked to it — so both feeds reload.
    await waitFor(() => expect(vi.mocked(fetchVestingSchedule)).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(vi.mocked(fetchEvents)).toHaveBeenCalledTimes(2))
  })

  it('vests a "2 years, quarterly" grant in eighths — the vesting, not the kind, sets the schedule', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()

    fillNewGrant()
    type('Kind', 'special')
    type('Vesting', 'quarterly_2y')
    fireEvent.click(screen.getByRole('button', { name: 'Add grant' }))

    await waitFor(() => expect(vi.mocked(createRsuGrant)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createRsuGrant).mock.calls[0][0]).toMatchObject({
      kind: 'special',
      cliff_pct: '0.125',
      step_pct: '0.125',
    })
  })

  it('reveals the cliff and step boxes only for a custom vesting, starting from the shape it leaves', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()

    fillNewGrant()
    expect(screen.queryByLabelText('Cliff %')).toBeNull()
    type('Vesting', 'cliff_1y')
    type('Vesting', 'custom')
    // In the percents the boxes speak, from the 1-year cliff it was just on.
    expect(field('Cliff %').value).toBe('25%')
    expect(field('Step %').value).toBe('6.25%')
    type('Cliff %', '31.25')
    fireEvent.click(screen.getByRole('button', { name: 'Add grant' }))

    await waitFor(() => expect(vi.mocked(createRsuGrant)).toHaveBeenCalledTimes(1))
    // Digit for digit: "31.25" is 0.3125, never a float's 0.31250000000000006.
    expect(vi.mocked(createRsuGrant).mock.calls[0][0]).toMatchObject({
      cliff_pct: '0.3125',
      step_pct: '0.0625',
    })
  })

  it('fences a custom percent that is not a plain decimal, where no 422 is behind it', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()

    fillNewGrant()
    type('Vesting', 'custom')
    // "1e1" is a legal Decimal server-side: it would be stored as ten percent, unasked.
    type('Step %', '1e1')
    fireEvent.click(screen.getByRole('button', { name: 'Add grant' }))

    expect(await screen.findByText('Cliff and step must be plain percents, like 6.25')).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(field('Step %')))
    expect(vi.mocked(createRsuGrant)).not.toHaveBeenCalled()
  })

  it('points a refused custom vesting at the box that is wrong — a typed % sign is not wrong', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()

    fillNewGrant()
    type('Vesting', 'custom')
    // The cliff, sign and all, is a percent the form takes; the step is the box to fix.
    type('Cliff %', '12.5%')
    type('Step %', 'abc')
    fireEvent.click(screen.getByRole('button', { name: 'Add grant' }))

    expect(await screen.findByText('Cliff and step must be plain percents, like 6.25')).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(field('Step %')))
    expect(vi.mocked(createRsuGrant)).not.toHaveBeenCalled()
  })

  it('puts the caret back on the LABEL after a save, never on the kind select', async () => {
    // The reload is held, so the save's own caret can be read before the list lands: since the
    // dialogs, an add's save then closes its dialog (2026-12-09 dialog surfaces D15) and the caret
    // moves on to the saved row. The create answers the new-hire grant, which the reload adds.
    const reload = deferred<VestingScheduleOut>()
    vi.mocked(fetchVestingSchedule)
      .mockResolvedValueOnce({ ...SCHEDULE, grants: [GRANT_FOCAL] })
      .mockReturnValueOnce(reload.promise)
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()
    // The slot's own reveal puts the caret in Label. It is moved to Add grant below, so the caret
    // the save hands back to Label is the save's — as it was when the form was always open.
    await waitFor(() => expect(document.activeElement).toBe(field('Label')))

    fillNewGrant()
    const add = screen.getByRole('button', { name: 'Add grant' })
    add.focus()
    fireEvent.click(add)

    await waitFor(() => expect(vi.mocked(createRsuGrant)).toHaveBeenCalledTimes(1))
    // The first TYPED field, not the first field (spec §5.1 as applied to this form): the
    // form opens on a <select>, and a refocused select is one accidental wheel-scroll from
    // silently changing a grant's kind.
    await waitFor(() => expect(document.activeElement).toBe(field('Label')))
    expect(field('Label').value).toBe('')
    expect(screen.getByRole('dialog', { name: 'New grant' })).toBeTruthy()

    await act(async () => {
      reload.resolve(SCHEDULE)
    })
    // The list has the saved grant: the dialog lets go, and its row takes the caret.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit the FY29 new hire grant' })))
    expect(grantForm().hidden).toBe(true)
  })

  it('reads a stored grant’s vesting as its preset on edit, sends the FULL row, and keeps it when the kind changes', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY29 new hire grant' }))
    // The boxes seed from the row, verbatim — the rounding box and the statement facts included.
    expect(field('Label').value).toBe('FY29 new hire')
    expect(field('Kind').value).toBe('new_hire')
    expect(field('Shares').value).toBe('800')
    // kind="plain" over a Numeric(14,4): the stored string stands as it arrived, and travels
    // on the PATCH below unchanged.
    expect(field('Price at grant').value).toBe('50.1250')
    // '0.2500' / '0.0625' is the 1-year cliff by value.
    expect(field('Vesting').value).toBe('cliff_1y')
    expect(screen.queryByLabelText('Cliff %')).toBeNull()
    expect(field('Grant date').value).toBe('2028-03-08')
    expect(field('Award ID').value).toBe('NH-1001')
    expect(field('Review').value).toBe('')
    expect(field('Vest rounding').value).toBe('10')

    // The query must retry: this button's own text (Add → Save) flips on the same
    // edit-mode re-render, which races parallel-load scheduling under the full suite.
    // Exercise the stored-row serializer; an unchanged Save is quiet.
    fireEvent.submit((await screen.findByRole('button', { name: 'Save grant' })).closest('form')!)
    await waitFor(() => expect(vi.mocked(updateRsuGrant)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updateRsuGrant).mock.calls[0][0]).toBe(11)
    // The FULL row on PATCH — the router validates the merged grant.
    expect(vi.mocked(updateRsuGrant).mock.calls[0][1]).toEqual({
      kind: 'new_hire',
      label: 'FY29 new hire',
      focal_year: 2028,
      shares: 800,
      grant_price: '50.1250',
      first_vest_date: '2029-03-21',
      // The preset's own strings — the same Numeric(7,4) values the row holds.
      cliff_pct: '0.25',
      step_pct: '0.0625',
      vest_quantum: 10,
      notes: null,
      grant_date: '2028-03-08',
      grant_value: null,
      award_id: 'NH-1001',
      comp_event_id: null,
    })

    const editAgain = screen.getByRole('button', { name: 'Edit the FY29 new hire grant' })
    await waitFor(() => expect(editAgain.getAttribute('aria-disabled')).not.toBe('true'))
    fireEvent.click(editAgain)
    type('Kind', 'refresh')
    fireEvent.click(await screen.findByRole('button', { name: 'Save grant' }))
    await waitFor(() => expect(vi.mocked(updateRsuGrant)).toHaveBeenCalledTimes(2))
    // The kind is descriptive: a grant relabelled Focal keeps the schedule it vests on.
    expect(vi.mocked(updateRsuGrant).mock.calls[1][1]).toMatchObject({
      kind: 'refresh',
      cliff_pct: '0.25',
      step_pct: '0.0625',
    })
  })

  it('opens a stored shape no preset names on Custom, in its own percents', async () => {
    vi.mocked(fetchVestingSchedule).mockResolvedValue({
      ...SCHEDULE,
      grants: [GRANT_NEW_HIRE, { ...GRANT_FOCAL, cliff_pct: '0.3125' }],
    })
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY31 Focal grant' }))
    expect(field('Vesting').value).toBe('custom')
    expect(field('Cliff %').value).toBe('31.25%')
    expect(field('Step %').value).toBe('6.25%')
  })

  it('clears the nullable columns with an explicit null', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY31 Focal grant' }))
    expect(field('Grant notes').value).toBe('from the FY31 statement')
    expect(field('Review').value).toBe('3')
    type('Grant notes', '')
    type('Grant focal year', '')
    type('Grant date', '')
    type('Target value', '')
    type('Review', '')
    fireEvent.click(screen.getByRole('button', { name: 'Save grant' }))

    await waitFor(() => expect(vi.mocked(updateRsuGrant)).toHaveBeenCalledTimes(1))
    const body = vi.mocked(updateRsuGrant).mock.calls[0][1]
    // Present-and-null, never omitted: these are the nullable columns, and an omitted key is a
    // no-op on PATCH.
    for (const key of ['focal_year', 'notes', 'grant_date', 'grant_value', 'comp_event_id'] as const) {
      expect(Object.keys(body)).toContain(key)
      expect(body[key]).toBeNull()
    }
  })

  it('clears a copied award ID with an explicit null', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY29 new hire grant' }))
    type('Award ID', '   ')
    fireEvent.click(screen.getByRole('button', { name: 'Save grant' }))

    await waitFor(() => expect(vi.mocked(updateRsuGrant)).toHaveBeenCalledTimes(1))
    const body = vi.mocked(updateRsuGrant).mock.calls[0][1]
    expect(Object.keys(body)).toContain('award_id')
    expect(body.award_id).toBeNull()
  })

  it('fences a fractional share count before spending a request', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()

    fillNewGrant()
    type('Shares', '240.6')
    fireEvent.click(screen.getByRole('button', { name: 'Add grant' }))

    expect(await screen.findByText('Shares must be a whole number')).toBeTruthy()
    expect(vi.mocked(createRsuGrant)).not.toHaveBeenCalled()
  })

  it('fences a price that is not a plain decimal, where no 422 is behind it', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()

    fillNewGrant()
    // "1e-3" is a legal Decimal server-side: it would be STORED as 0.001 with no complaint.
    type('Price at grant', '1e-3')
    fireEvent.click(screen.getByRole('button', { name: 'Add grant' }))

    expect(await screen.findByText('Price at grant must be a number')).toBeTruthy()
    expect(vi.mocked(createRsuGrant)).not.toHaveBeenCalled()
  })

  it('answers a mistyped focal year in the server’s own sentence', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()

    fillNewGrant()
    type('Grant focal year', '20328')
    fireEvent.click(screen.getByRole('button', { name: 'Add grant' }))

    expect(await screen.findByText('focal_year must be between 1990 and 2100')).toBeTruthy()
    expect(vi.mocked(createRsuGrant)).not.toHaveBeenCalled()
  })

  it('renders a 409 verbatim and keeps the typed row', async () => {
    vi.mocked(createRsuGrant).mockRejectedValue(
      new ApiError("award ID 'AW-2041' is already on another grant", 409),
    )
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()

    fillNewGrant()
    type('Award ID', 'AW-2041')
    fireEvent.click(screen.getByRole('button', { name: 'Add grant' }))

    expect(await screen.findByText("award ID 'AW-2041' is already on another grant")).toBeTruthy()
    expect(field('Label').value).toBe('FY33 Focal grant')
    expect(field('Award ID').value).toBe('AW-2041')
    expect(vi.mocked(fetchVestingSchedule)).toHaveBeenCalledTimes(1)
  })

  it('shuts the seed chips and the row Edits while a save is in flight', async () => {
    const slow = deferred<RsuGrantOut>()
    vi.mocked(createRsuGrant).mockReturnValueOnce(slow.promise)
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    const chip = () =>
      screen.getByRole('button', {
        name: 'Add FY30 Focal grant — 3,600 sh @ $6.25',
      }) as HTMLButtonElement
    const edit = () =>
      screen.getByRole('button', { name: 'Edit the FY29 new hire grant' }) as HTMLButtonElement
    expect(chip().disabled).toBe(false)

    openGrantForm()
    fillNewGrant()
    fireEvent.click(screen.getByRole('button', { name: 'Add grant' }))

    // Both of these fill the same form the save is about to reset (submit's
    // `setForm(EMPTY_GRANT)`), so an offer taken — or a row opened — mid-flight would be
    // wiped a moment after it was clicked. They shut with the rest of the panel.
    await waitFor(() => expect(chip().disabled).toBe(true))
    expect(edit().getAttribute('aria-disabled')).toBe('true')

    await act(async () => {
      slow.resolve(GRANT_NEW_HIRE)
    })
    expect(chip().disabled).toBe(false)
    expect(edit().getAttribute('aria-disabled')).not.toBe('true')
  })

  it('deletes a grant and restores its original id through the change batch', async () => {
    vi.mocked(fetchVestingSchedule).mockResolvedValueOnce(SCHEDULE)
      .mockResolvedValueOnce({ ...SCHEDULE, grants: [GRANT_NEW_HIRE] })
      .mockResolvedValueOnce(SCHEDULE)
    render(<ToastProvider><MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter></ToastProvider>)
    const remove = await screen.findByRole('button', { name: 'Delete the FY31 Focal grant' })
    remove.focus()
    fireEvent.click(remove)
    // Said once: the label already ends in "grant".
    await screen.findByText('Deleted the FY31 Focal grant')
    expect(screen.queryByRole('button', { name: 'Edit the FY31 Focal grant' })).toBeNull()
    // Delete sits in the row's menu, which a browser cannot focus while it is closed: the caret lands on
    // the neighbour's kebab (2026-12-16 secondary tabs UX spec §3.2).
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions for FY29 new hire grant' }))
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await screen.findByText('Restored the FY31 Focal grant')
    expect(undoBatch).toHaveBeenCalledWith('grant-batch')
    expect(createRsuGrant).not.toHaveBeenCalled()
    const row = grantRow('FY31 Focal grant')
    expect(row.getAttribute('data-grant-id')).toBe('12')
    // …and an Undo puts it on the restored row's kebab (spec §3.2).
    expect(document.activeElement).toBe(within(row).getByRole('button', { name: 'More actions for FY31 Focal grant' }))
    expect(row.hasAttribute('data-flash')).toBe(true)
  })
})

describe('CompPage — the grants card, the list first (2026-12-08 manage tabs redesign spec §3.2)', () => {
  // Every test here starts and ends with no queued one-off answer. The file's afterEach only CLEARS
  // mocks, which keeps a mock…Once queue: a test that stops before its last load, or before its held
  // create or delete is called, would hand its queued answers — a never-resolving promise among them
  // — to the next test, and a failing run would fail somewhere else too. The file's beforeEach puts
  // the create's and the delete's defaults back.
  beforeEach(() => {
    vi.mocked(fetchVestingSchedule).mockReset().mockResolvedValue(SCHEDULE)
  })
  afterEach(() => {
    vi.mocked(fetchVestingSchedule).mockReset()
    vi.mocked(createRsuGrant).mockReset()
    vi.mocked(deleteRsuGrant).mockReset()
  })

  it('says what a grant is in one line, the schedule on Vesting, and keeps the rest in the title’s hint', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    const rules = grantsCard().querySelector('p.drill-hint') as HTMLElement
    expect(rules.className).toBe('drill-hint form-rules')
    expect(rules.textContent).toBe(
      "Parameters, not tranches: each grant's vests are recomputed from these fields on every read — the schedule is on Vesting.",
    )
    // The stale "below": the schedule is the Vesting view's, not this card's.
    expect(grantsCard().textContent).not.toContain('the schedule below')
    fireEvent.click(within(grantsCard()).getByRole('button', { name: hintLabel(GRANTS_HINT) }))
    expect(screen.getByRole('tooltip').textContent).toBe(GRANTS_HINT)
  })

  it('lists the grants first, with the form closed behind "+ New grant"', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    expect(grantForm().hidden).toBe(true)
    expect(grantSlot().textContent).toBe('+ New grant')
    expect(grantSlot().parentElement!.hidden).toBe(false)
    expectInDocumentOrder(grantsTable(), grantSlot())
    // The slot opens a dialog (2026-12-09 dialog surfaces spec §4 #1): closed, the form waits out of
    // the page, never unmounted, and no dialog is up.
    expect(grantSlot().getAttribute('aria-haspopup')).toBe('dialog')
    expect(grantsCard().contains(grantForm())).toBe(false)
    expect(screen.queryByRole('dialog')).toBeNull()
    // Out of the accessibility tree while closed: its submit is not offered.
    expect(screen.queryByRole('button', { name: 'Add grant' })).toBeNull()
  })

  it('opens from the slot in its own dialog, with the caret in Label, never on the Kind picker', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    fireEvent.click(grantSlot())
    expect(grantForm().hidden).toBe(false)
    // Titled with the inset head's words, large for its four groups (spec §4 #1). The slot stays under
    // the list: the caret comes back to it.
    const dialog = screen.getByRole('dialog', { name: 'New grant' })
    expect(dialog.contains(grantForm())).toBe(true)
    expect(dialog.classList.contains('dialog-l')).toBe(true)
    expect(dialog.querySelector('.dialog-subtitle')).toBeNull()
    expect(grantSlot().parentElement!.hidden).toBe(false)
    await waitFor(() => expect(document.activeElement).toBe(field('Label')))
  })

  it('closes on Close, keeping the draft, with the caret on the slot that now says so', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    openGrantForm()
    // The slot's reveal lands first, as it does before anyone can type.
    await waitFor(() => expect(document.activeElement).toBe(field('Label')))
    type('Label', 'FY33 Focal grant')
    // Its name says which form it shuts; its face says only "Close".
    const close = within(grantForm()).getByRole('button', { name: 'Close the new grant form' })
    expect(close.textContent).toBe('Close')
    fireEvent.click(close)
    expect(grantForm().hidden).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(grantSlot())
    expect(grantSlot().textContent).toBe('+ New grant · draft kept')
    openGrantForm()
    expect(field('Label').value).toBe('FY33 Focal grant')
  })

  it('closes on Escape or the dialog’s × in add mode, the way Close does', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    openGrantForm()
    await waitFor(() => expect(document.activeElement).toBe(field('Label')))
    fireEvent.keyDown(field('Label'), { key: 'Escape' })
    expect(grantForm().hidden).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(grantSlot())

    openGrantForm()
    fireEvent.click(within(screen.getByRole('dialog', { name: 'New grant' })).getByRole('button', { name: 'Close' }))
    expect(grantForm().hidden).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(grantSlot())
  })

  // 2026-12-09 dialog polish D33, replacing D6: a click outside puts the form away as Close does — an
  // add keeps its draft, so nothing typed is lost to it and nothing asks.
  it('puts the form away on a click outside, the draft kept and the caret on the slot (D33)', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    openGrantForm()
    type('Label', 'FY33 Focal grant')
    const backdrop = document.querySelector('.dialog-layer > .dialog-backdrop') as HTMLElement
    fireEvent.pointerDown(backdrop)
    fireEvent.click(backdrop)
    expect(grantForm().hidden).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(grantSlot())
    expect(field('Label').value).toBe('FY33 Focal grant')
  })

  it('opens a row’s Edit in the dialog; Cancel, Escape and × each end the edit on the row’s Edit', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')
    expect(grantForm().hidden).toBe(true)

    const edit = screen.getByRole('button', { name: 'Edit the FY29 new hire grant' })
    expect(edit.getAttribute('aria-haspopup')).toBe('dialog')
    const endings = [
      () => fireEvent.click(within(grantForm()).getByRole('button', { name: 'Cancel the grant edit' })),
      // The provider's Escape is the edit's Escape now (spec §3.3): it runs the edit's own Cancel.
      () => fireEvent.keyDown(field('Label'), { key: 'Escape' }),
      () => fireEvent.click(within(screen.getByRole('dialog', { name: 'Edit grant' })).getByRole('button', { name: 'Close' })),
    ]
    for (const end of endings) {
      fireEvent.click(edit)
      expect(grantForm().hidden).toBe(false)
      // The inset head's words: the mode as the title, the row's label under it (spec §3.3).
      const dialog = screen.getByRole('dialog', { name: 'Edit grant' })
      expect(dialog.querySelector('.dialog-subtitle')?.textContent).toBe('FY29 new hire')
      await waitFor(() => expect(document.activeElement).toBe(field('Label')))
      // An edit has its own Cancel, never add mode's Close.
      expect(within(grantForm()).queryByRole('button', { name: 'Close the new grant form' })).toBeNull()
      end()
      expect(grantForm().hidden).toBe(true)
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(edit)
      expect(grantSlot().parentElement!.hidden).toBe(false)
    }
  })

  it('keeps the rows and the seed chips under the scrim while the dialog is open: one form at a time', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')
    const page = () => grantsCard().closest('.detail-layout-content') as HTMLElement
    expect(page().hasAttribute('inert')).toBe(false)

    // Batch 2's inset let a row's Edit or a seed chip take over a form already open. Under a dialog
    // the page is inert (2026-12-09 dialog surfaces spec §2.2): neither can be pressed until it closes.
    openGrantForm()
    expect(page().hasAttribute('inert')).toBe(true)
    fireEvent.click(within(grantForm()).getByRole('button', { name: 'Close the new grant form' }))
    expect(page().hasAttribute('inert')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY29 new hire grant' }))
    expect(page().hasAttribute('inert')).toBe(true)
    fireEvent.click(within(grantForm()).getByRole('button', { name: 'Cancel the grant edit' }))
    expect(page().hasAttribute('inert')).toBe(false)

    // With no dialog up, a chip opens the add dialog with its offer in the boxes (spec §1.6).
    fireEvent.click(screen.getByRole('button', { name: 'Add FY30 Focal grant — 3,600 sh @ $6.25' }))
    expect(screen.getByRole('dialog', { name: 'New grant' })).toBeTruthy()
    const head = () => grantForm().querySelector(':scope > .form-inset-head') as HTMLElement
    expect(head().querySelector('h3.form-inset-title')?.textContent).toBe('New grant')
    expect(head().querySelector('.form-inset-mode')).toBeNull()
    expect(field('Label').value).toBe('FY30 Focal grant')
    expect(field('Review').value).toBe('1')
    expect(field('Shares').value).toBe('3600')
    expect(field('Price at grant').value).toBe('6.2500')
    // Add mode's own foot: the add and Close, never the edit's Cancel.
    expect(within(grantForm()).getByRole('button', { name: 'Add grant' })).toBeTruthy()
    expect(within(grantForm()).getByRole('button', { name: 'Close the new grant form' })).toBeTruthy()
    expect(within(grantForm()).queryByRole('button', { name: 'Cancel the grant edit' })).toBeNull()
  })

  it('shows the slot, not the form, for an empty list, and the first add closes its dialog (D10, D15)', async () => {
    vi.mocked(fetchVestingSchedule).mockResolvedValueOnce(EMPTY_SCHEDULE).mockResolvedValueOnce(SCHEDULE)
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('No grants yet.')

    // Batch 2 opened the form as the empty state; an empty list now waits behind its slot (D10).
    expect(grantForm().hidden).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(grantSlot().parentElement!.hidden).toBe(false)
    expectInDocumentOrder(within(grantsCard()).getByText('No grants yet.'), grantSlot())
    openGrantForm()
    // Add mode offers Close even with no list behind it: the draft waits behind the slot.
    expect(within(grantForm()).getByRole('button', { name: 'Close the new grant form' })).toBeTruthy()
    fillNewGrant()
    fireEvent.click(screen.getByRole('button', { name: 'Add grant' }))
    await screen.findByRole('button', { name: 'Edit the FY29 new hire grant' })
    // No latch any more: the first add closes its dialog, as every add does (D15).
    await waitFor(() => expect(grantForm().hidden).toBe(true))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('never strands the caret in a form that hides: an edit whose row went away ends on the slot', async () => {
    // Another tab deleted the grant under the open edit, and a reload lands while the edit's dialog is
    // up, the way one can start there: a grant is deleted with no dialog open, an edit opens, and the
    // delete's Undo is pressed on its toast, outside the page the dialog makes inert (spec §2.2). The
    // Undo's reload brings that grant back and not the one in edit. Cancel's focusRow then has no row,
    // and falls back to the form's own submit, parked with its form as the dialog closes: the dialog
    // hands the caret to its slot instead (spec §10.1 I1), never to <body>.
    vi.mocked(fetchVestingSchedule)
      .mockResolvedValueOnce(SCHEDULE)
      // The delete's reload: the list without the new-hire grant.
      .mockResolvedValueOnce({ ...SCHEDULE, grants: [GRANT_FOCAL] })
      // The Undo's reload: the new-hire grant back, the focal grant gone in the other tab.
      .mockResolvedValueOnce({ ...SCHEDULE, grants: [GRANT_NEW_HIRE] })
    render(<ToastProvider><MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter></ToastProvider>)
    await screen.findByText('RSU grants')

    fireEvent.click(screen.getByRole('button', { name: 'Delete the FY29 new hire grant' }))
    await screen.findByText('Deleted the FY29 new hire grant')
    const edit = screen.getByRole('button', { name: 'Edit the FY31 Focal grant' })
    // The delete holds the panel until its toast is up; the Edit takes a press again after it.
    await waitFor(() => expect(edit.getAttribute('aria-disabled')).not.toBe('true'))
    fireEvent.click(edit)
    expect(grantForm().hidden).toBe(false)
    const undo = screen.getByRole('button', { name: 'Undo' })
    expect(edit.closest('[inert]')).not.toBeNull()
    expect(undo.closest('[inert]')).toBeNull()
    fireEvent.click(undo)
    await screen.findByText('Restored the FY29 new hire grant')
    expect(undoBatch).toHaveBeenCalledWith('grant-batch')
    expect(screen.queryByRole('button', { name: 'Edit the FY31 Focal grant' })).toBeNull()
    // Still in its edit: the row going away is no Cancel.
    expect(grantForm().hidden).toBe(false)

    fireEvent.click(within(grantForm()).getByRole('button', { name: 'Cancel the grant edit' }))
    expect(grantForm().hidden).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(grantSlot())
  })

  it('never drops the caret to <body> when an edit’s save closes the dialog: the row’s Edit holds it', async () => {
    // The reload is held, so the moment between the edit ending and the list landing can be read.
    const reload = deferred<VestingScheduleOut>()
    vi.mocked(fetchVestingSchedule).mockResolvedValueOnce(SCHEDULE).mockReturnValueOnce(reload.promise)
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    const edit = screen.getByRole('button', { name: 'Edit the FY29 new hire grant' })
    fireEvent.click(edit)
    await waitFor(() => expect(document.activeElement).toBe(field('Label')))
    type('Grant notes', 'statement checked')
    // The query must retry, as the edit tests above say: the button's text flips Add → Save.
    const save = await within(grantForm()).findByRole('button', { name: 'Save grant' })
    save.focus()
    fireEvent.click(save)

    // The save ends the edit before its reload lands, so the dialog closes first. The save's focusRow
    // waited for it (the page under it is inert) and lands on the row's Edit as it closes; the
    // dialog's own hand-back to the slot then finds the caret settled, and leaves it there.
    await waitFor(() => expect(grantForm().hidden).toBe(true))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement).toBe(edit)
    reload.resolve({ ...SCHEDULE, grants: [{ ...GRANT_NEW_HIRE, notes: 'statement checked' }, GRANT_FOCAL] })
    // The reload's own reveal still lands on the saved row: it flashes, and the caret stays on its Edit.
    await waitFor(() => expect(grantRow('FY29 new hire grant').hasAttribute('data-flash')).toBe(true))
    expect(document.activeElement).toBe(edit)
  })

  it('keeps every box, its id and its place in the typing order', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()

    // The Kind picker and Grant notes carry no id: their label names them.
    const boxes = [...grantForm().querySelectorAll('input, select')].map(
      (box) => box.id || box.closest('label')!.firstChild!.textContent,
    )
    expect(boxes).toEqual([
      'Kind', 'grant-label', 'comp-grant-review', 'grant-focal-year', 'comp-grant-date', 'grant-shares',
      'grant-price', 'comp-grant-value', 'comp-grant-vesting', 'grant-first-vest', 'grant-vest-quantum',
      'comp-grant-award', 'Grant notes',
    ])
  })

  it('groups the boxes in their typing order: Grant, Terms, Vesting, Records', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()

    const labelsIn = (group: Element) =>
      [...group.querySelectorAll('label.form-field')].map((label) => label.firstChild?.textContent)
    const groups = () => [...grantForm().querySelectorAll('fieldset.form-group')]
    expect(groups().map((group) => [group.querySelector(':scope > legend.form-group-title')?.textContent, labelsIn(group)])).toEqual([
      ['Grant', ['Kind', 'Label', 'Review', 'Grant focal year']],
      ['Terms', ['Grant date', 'Shares', 'Price at grant', 'Target value']],
      ['Vesting', ['Vesting', 'First vest', 'Vest rounding']],
      ['Records', ['Award ID', 'Grant notes']],
    ])
    // Custom's two boxes join the Vesting group, right after its picker — where they always sat.
    type('Vesting', 'custom')
    expect(labelsIn(groups()[2])).toEqual(['Vesting', 'Cliff %', 'Step %', 'First vest', 'Vest rounding'])
    // Grant notes takes the grid's full width.
    expect(field('Grant notes').closest('label')!.className).toBe('form-field form-field-wide')
  })

  it('titles the form by its mode: New grant, or Edit grant with the row’s label', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()

    // The dialog's header carries the head's words (spec §3.3); the head itself stays in the form
    // as on main, hidden by the dialog's CSS (M9).
    const subtitle = () => screen.getByRole('dialog').querySelector('.dialog-subtitle')
    const head = () => grantForm().querySelector(':scope > .form-inset-head') as HTMLElement
    expect(screen.getByRole('dialog', { name: 'New grant' })).toBeTruthy()
    expect(subtitle()).toBeNull()
    expect(head().querySelector('h3.form-inset-title')?.textContent).toBe('New grant')
    expect(head().querySelector('.form-inset-mode')).toBeNull()
    fireEvent.click(within(grantForm()).getByRole('button', { name: 'Close the new grant form' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY29 new hire grant' }))
    expect(screen.getByRole('dialog', { name: 'Edit grant' })).toBeTruthy()
    expect(subtitle()?.textContent).toBe('FY29 new hire')
    expect(head().querySelector('h3.form-inset-title')?.textContent).toBe('Edit grant')
    expect(head().querySelector('.form-inset-mode')?.textContent).toBe('FY29 new hire')
  })

  it('keeps the save, then Close, then the status text and any refusal in the add inset’s foot', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()

    const foot = grantForm().querySelector(':scope > .form-inset-foot') as HTMLElement
    const add = within(foot).getByRole('button', { name: 'Add grant' })
    // Still inside the <form>: native Enter-to-submit depends on it.
    expect(add.getAttribute('type')).toBe('submit')
    const close = within(foot).getByRole('button', { name: 'Close the new grant form' })
    // The page's old grid is gone from the form: the grammar draws it now, in a dialog that is its
    // frame (no raised inset: 2026-12-09 dialog surfaces spec §3.3), under the form's own class.
    expect(grantForm().className).toBe('form-inset comp-grant-form')
    expect(grantForm().querySelector('.comp-form-actions, .span-2')).toBeNull()
    fillNewGrant()
    type('Shares', '240.6')
    fireEvent.click(add)
    const refusal = (await within(foot).findByText('Shares must be a whole number')).closest('.error-banner') as HTMLElement
    expect(refusal).toBeTruthy()
    // Every inset's order (spec §1.4): the submit, Close in add mode, then the status text.
    expectInDocumentOrder(add, close, within(foot).getByText('Unsaved changes'), refusal)
  })

  it('puts Cancel beside the save in edit mode, the status text after it', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY29 new hire grant' }))
    const foot = grantForm().querySelector(':scope > .form-inset-foot') as HTMLElement
    // The query must retry, as the edit tests above say: the button's text flips Add → Save.
    const save = await within(foot).findByRole('button', { name: 'Save grant' })
    type('Grant notes', 'statement checked')
    expectInDocumentOrder(
      save,
      within(foot).getByRole('button', { name: 'Cancel the grant edit' }),
      within(foot).getByText('Unsaved changes'),
    )
  })

  it('hands the caret to the slot when a delete’s last fallback is the closed form', async () => {
    // The neighbour the delete aimed for is gone after the reload too (another tab's work), so the
    // record feedback falls back to the form's submit — hidden while the inset is closed.
    vi.mocked(fetchVestingSchedule)
      .mockResolvedValueOnce(SCHEDULE)
      .mockResolvedValueOnce({ ...SCHEDULE, grants: [GRANT_SPECIAL] })
    render(<ToastProvider><MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter></ToastProvider>)
    const remove = await screen.findByRole('button', { name: 'Delete the FY31 Focal grant' })
    remove.focus()
    fireEvent.click(remove)

    await screen.findByText('Deleted the FY31 Focal grant')
    expect(grantForm().hidden).toBe(true)
    expect(document.activeElement).toBe(grantSlot())
    expect(document.activeElement?.closest('[hidden]')).toBeNull()
  })

  it('lands a delete that empties the list on the slot, the form still closed (D10)', async () => {
    vi.mocked(fetchVestingSchedule)
      .mockResolvedValueOnce({ ...SCHEDULE, grants: [GRANT_FOCAL] })
      .mockResolvedValueOnce(EMPTY_SCHEDULE)
    render(<ToastProvider><MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter></ToastProvider>)
    const remove = await screen.findByRole('button', { name: 'Delete the FY31 Focal grant' })
    expect(grantForm().hidden).toBe(true)
    remove.focus()
    fireEvent.click(remove)

    // Batch 2 opened the form as the empty state and landed on its Add grant; an empty list now
    // waits behind its slot (2026-12-09 dialog surfaces D10), which takes the caret.
    await screen.findByText('Deleted the FY31 Focal grant')
    await screen.findByText('No grants yet.')
    expect(grantForm().hidden).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(grantSlot())
  })

  it('says when the grants table runs on under its pinned actions', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    expect((grantsTable().parentElement as HTMLElement).className).toBe('comp-scroll')
    // jsdom lays nothing out: the box is faked as own properties, then announced by a scroll
    // (useScrollEdges.test.ts's box()). The hook binds its scroll listener in a passive effect, which
    // can still be pending when the rows first show, so the box is faked and announced again until
    // the listener has heard it.
    await waitFor(() => {
      const scroller = grantsTable().parentElement as HTMLElement
      Object.defineProperty(scroller, 'scrollWidth', { value: 1400, configurable: true })
      Object.defineProperty(scroller, 'clientWidth', { value: 1100, configurable: true })
      scroller.dispatchEvent(new Event('scroll'))
      expect(scroller.getAttribute('data-scroll-more')).toBe('right')
    })
  })

  // Quiet rows (2026-12-16 secondary tabs UX spec §3.1, §3.4): the cell stays a plain table cell — a td set
  // to flex is boxed into an anonymous cell only as tall as its buttons, and a grant's warning line outgrew
  // it — its one child RowActions' group: Edit as the primary, the kebab, and Delete alone in the menu.
  it('holds each grant’s actions in the shared row group inside a plain cell: Edit, then Delete in the menu', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    const rows = grantsTable().querySelectorAll('tbody tr')
    expect(rows).toHaveLength(2)
    for (const name of ['FY31 Focal grant', 'FY29 new hire grant']) {
      const cell = grantRow(name).querySelector(':scope > td.row-actions') as HTMLElement
      expect([...cell.children].map((child) => child.className)).toEqual(['row-actions-group'])
      const edit = within(cell).getByRole('button', { name: `Edit the ${name}` })
      const more = within(cell).getByRole('button', { name: `More actions for ${name}` })
      expect(edit.classList.contains('row-action-primary')).toBe(true)
      expect(edit.nextElementSibling).toBe(more)
      const menu = within(cell).getByRole('group', { name: `More actions for ${name}` })
      expect(more.getAttribute('popovertarget')).toBe(menu.id)
      const items = [...menu.querySelectorAll('button')]
      expect(items.map((item) => item.getAttribute('aria-label'))).toEqual([`Delete the ${name}`])
      expect(items[0]?.classList.contains('row-action-danger')).toBe(true)
    }
  })

  it('shuts every grant’s kebab while a delete is in flight: the menu cannot open (spec §3.2)', async () => {
    let finish!: (value: { batchId: string | null }) => void
    vi.mocked(deleteRsuGrant).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    render(<ToastProvider><MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter></ToastProvider>)
    await screen.findByText('RSU grants')
    const more = screen.getByRole('button', { name: 'More actions for FY29 new hire grant' })
    expect(more.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Delete the FY31 Focal grant' }))
    expect(more.getAttribute('aria-disabled')).toBe('true')
    const press = new MouseEvent('click', { bubbles: true, cancelable: true })
    more.dispatchEvent(press)
    expect(press.defaultPrevented).toBe(true)
    await act(async () => finish({ batchId: null }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'More actions for FY29 new hire grant' }).getAttribute('aria-disabled')).toBeNull())
  })

  it('holds Close, × and Escape while a save is in flight, so its status is never put away unseen', async () => {
    // The create is held, so the save's own moment can be read (spec §1.2: a save in flight holds
    // the form — the form's own saving flag, not the panel's busy, which a delete sets too).
    const slow = deferred<RsuGrantOut>()
    vi.mocked(createRsuGrant).mockReturnValueOnce(slow.promise)
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    openGrantForm()
    fillNewGrant()
    fireEvent.click(screen.getByRole('button', { name: 'Add grant' }))
    expect(vi.mocked(createRsuGrant)).toHaveBeenCalledTimes(1)
    const close = () =>
      within(grantForm()).getByRole('button', { name: 'Close the new grant form' }) as HTMLButtonElement
    // Still offered, so the foot does not jump — only held, the house way: quiet, never natively
    // disabled (that would drop a caret on it to <body>), and a press is swallowed.
    expect(close().getAttribute('aria-disabled')).toBe('true')
    expect(close().disabled).toBe(false)
    fireEvent.click(close())
    expect(grantForm().hidden).toBe(false)
    fireEvent.keyDown(field('Label'), { key: 'Escape' })
    expect(grantForm().hidden).toBe(false)
    // The dialog's own × is held the same way.
    const x = within(screen.getByRole('dialog', { name: 'New grant' })).getByRole('button', { name: 'Close' })
    expect(x.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(x)
    expect(grantForm().hidden).toBe(false)

    await act(async () => {
      slow.resolve(GRANT_NEW_HIRE)
    })
    // The save, its reload included, has landed: the add's dialog closes itself (2026-12-09 dialog
    // surfaces D15). The reload brought no new row to land on, so the caret is back on the slot.
    await waitFor(() => expect(grantForm().hidden).toBe(true))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(grantSlot())
  })

  it('leaves Close a plain Close while a delete runs: the hold is the form’s own save, not the card’s', async () => {
    // The delete is held, so the card's single-flight busy stays up (spec §1.2: only the form's own
    // saving flag holds the form — with nothing of the form's in flight there is no status to guard).
    const held = deferred<{ batchId: string | null }>()
    vi.mocked(deleteRsuGrant).mockReturnValueOnce(held.promise)
    render(<ToastProvider><MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter></ToastProvider>)
    await screen.findByText('RSU grants')

    // The delete first: while a dialog is open its button sits under the scrim (spec §2.2).
    fireEvent.click(screen.getByRole('button', { name: 'Delete the FY31 Focal grant' }))
    expect(vi.mocked(deleteRsuGrant)).toHaveBeenCalledTimes(1)
    openGrantForm()
    // The card is busy: the form's submit waits its turn behind the delete ...
    expect(screen.getByRole('button', { name: 'Add grant' }).getAttribute('aria-disabled')).toBe('true')
    // ... but neither its Close nor the dialog's × is held, and Close closes.
    const close = within(grantForm()).getByRole('button', { name: 'Close the new grant form' })
    expect(close.getAttribute('aria-disabled')).toBeNull()
    const x = within(screen.getByRole('dialog', { name: 'New grant' })).getByRole('button', { name: 'Close' })
    expect(x.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(close)
    expect(grantForm().hidden).toBe(true)

    await act(async () => {
      held.resolve({ batchId: 'grant-batch' })
    })
    await screen.findByText('Deleted the FY31 Focal grant')
  })
})

describe('CompPage — the forms in dialogs (2026-12-09 dialog surfaces spec §10.3)', () => {
  it('holds no card, rules line or drill hint inside any of its forms, so no page rule for those reaches in', async () => {
    // CompPage.css scopes .card, .drill-hint and .form-rules by .comp-page. In a dialog the forms sit
    // outside .comp-page, where those rules would no longer reach them — and nothing in the forms is
    // theirs to reach, so none needs another anchor (the hints, asides and foot buttons that were are
    // re-anchored on the forms: compPageCss.test.ts).
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')
    const holdsNone = (form: Element | null | undefined, which: string) => {
      expect(form, which).toBeTruthy()
      expect(form!.querySelector('.card, .drill-hint, .form-rules'), which).toBeNull()
    }
    holdsNone(grantForm(), 'the grant form')
    holdsNone(document.getElementById('comp-exception-scheduled')?.closest('form'), 'the exception form')
    // The review forms mount with their dialogs.
    fireEvent.click(screen.getByRole('button', { name: /^Record a comp review/ }))
    holdsNone(document.getElementById('comp-review-label')?.closest('form'), 'the statement form')
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Record a comp review' })).getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY31 Focal review' }))
    holdsNone(document.getElementById('comp-review-label')?.closest('form'), 'the review edit form')
  })
})

// The page's one banner after a schedule RELOAD failed with the tiles still up
// (motion spec §9's grammar, spelled out here rather than imported — these tests pin WORDS).
const SCHEDULE_STALE =
  "Couldn't load the vesting schedule — the server had a problem (HTTP 503). Showing earlier data for the vesting schedule."

describe('CompPage — shell frame', () => {
  it('renders through PageFrame and keeps both feeds’ strings', async () => {
    vi.mocked(fetchVestingSchedule)
      .mockResolvedValueOnce(SCHEDULE)
      .mockRejectedValueOnce(new ApiError('vesting unavailable', 503))
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    // One header for every page (spec §5) — the page's own title row is gone.
    expect(document.querySelector('.page-header')).toBeNull()
    expect(document.querySelector('.page-frame-header h1')?.textContent).toBe('Comp')

    fireEvent.click(screen.getByRole('button', { name: 'Delete the FY31 Focal grant' }))
    await waitFor(() => expect(vi.mocked(fetchVestingSchedule)).toHaveBeenCalledTimes(2))

    // The page's ONE banner prints the house sentence, to the word.
    expect((await screen.findByRole('alert')).textContent).toBe(`${SCHEDULE_STALE} Retry`)
  })
})

describe('CompPage — the two feeds are independent', () => {
  it('collapses both failed loads into one banner with one Retry', async () => {
    vi.mocked(fetchEvents).mockRejectedValueOnce(new ApiError('comp unavailable', 503))
    vi.mocked(fetchVestingSchedule).mockRejectedValueOnce(new ApiError('comp unavailable', 503))
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    // One reason behind both, so it is said once — above the tiles it disclaims.
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(
      "Couldn't load the vesting schedule and the comp reviews — the server had a problem " +
        '(HTTP 503) Retry',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(vi.mocked(fetchEvents)).toHaveBeenCalledTimes(2))
    expect(vi.mocked(fetchVestingSchedule)).toHaveBeenCalledTimes(2)
  })

  it('banners a schedule failure with a Retry while the events card still renders', async () => {
    vi.mocked(fetchVestingSchedule).mockRejectedValueOnce(
      new ApiError('vesting unavailable', 503),
    )
    vi.mocked(fetchVestingSchedule).mockResolvedValue(SCHEDULE)
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)

    expect(
      await screen.findByText("Couldn't load the vesting schedule — the server had a problem (HTTP 503)"),
    ).toBeTruthy()
    // The other feed answered: a 503 on one entity must not blank the other.
    expect(await screen.findByText('raise letter')).toBeTruthy()
    // Nothing stale behind a FIRST-load failure, so no stale cue.
    expect(screen.queryByText(/Showing earlier data/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Vesting' }))
    expect(await screen.findByText('Vesting schedule')).toBeTruthy()
    expect(screen.queryByText("Couldn't load the vesting schedule — the server had a problem (HTTP 503)")).toBeNull()
  })

  it('keeps the schedule up when a RELOAD of it fails, and says so', async () => {
    vi.mocked(fetchVestingSchedule)
      .mockResolvedValueOnce(SCHEDULE)
      .mockRejectedValueOnce(new ApiError('vesting unavailable', 503))
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()

    type('Label', 'half-typed grant')
    fireEvent.click(screen.getByRole('button', { name: 'Delete the FY31 Focal grant' }))
    await waitFor(() => expect(vi.mocked(fetchVestingSchedule)).toHaveBeenCalledTimes(2))

    expect(await screen.findByText(SCHEDULE_STALE)).toBeTruthy()
    expect(field('Label').value).toBe('half-typed grant')
    // …and still on screen: the inset stays open through the failed reload.
    expect(grantForm().hidden).toBe(false)
    // The strip is not drawn on Manage any more (2026-09-13 polish spec §12), so the tiles it
    // disclaims are read on the view that shows them — the banner is the frame's, above both.
    fireEvent.click(screen.getByRole('tab', { name: 'Vesting' }))
    expect(within(tile('Unvested')).getByText('780 sh')).toBeTruthy()
    // The stale cue leads the page's most prominent figures (2026-08-31 review round):
    // the banner sits ABOVE the hoisted tiles it disclaims, not below the fold.
    expectInDocumentOrder(
      screen.getByText(SCHEDULE_STALE),
      screen.getByText('Next vest'),
    )
  })

  it('reloads BOTH feeds after a comp review write', async () => {
    vi.mocked(fetchVestingSchedule).mockResolvedValue(SCHEDULE)
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByRole('button', { name: 'Delete the FY31 Focal review' })

    // A review is what the seed chips and the drift sentences are built from, so a review
    // write moves the schedule card even though it touches no grant.
    fireEvent.click(screen.getByRole('button', { name: 'Delete the FY32 Focal review' }))
    await waitFor(() => expect(vi.mocked(fetchEvents)).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(vi.mocked(fetchVestingSchedule)).toHaveBeenCalledTimes(2))
  })

  it('lets only the NEWEST of two overlapping schedule loads land', async () => {
    const slow = deferred<VestingScheduleOut>()
    const fast = deferred<VestingScheduleOut>()
    vi.mocked(fetchVestingSchedule)
      .mockResolvedValueOnce(SCHEDULE)
      .mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(fast.promise)
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    await screen.findByText('RSU grants')

    fireEvent.click(screen.getByRole('button', { name: 'Delete the FY31 Focal grant' }))
    await waitFor(() => expect(vi.mocked(fetchVestingSchedule)).toHaveBeenCalledTimes(2))
    // A different panel can refresh the same schedule while the grant reload waits.
    fireEvent.click(screen.getByRole('button', { name: 'Delete the FY30 Focal review' }))
    await waitFor(() => expect(vi.mocked(fetchVestingSchedule)).toHaveBeenCalledTimes(3))

    // The grant AND its tranches: a deleted grant takes its vest rows with it.
    fast.resolve({
      ...SCHEDULE,
      grants: [GRANT_NEW_HIRE],
      vests: VESTS.filter((vest) => vest.grant_id === GRANT_NEW_HIRE.id),
    })
    // Asked for by its row action, not by its label: the label is also the seed chip's and
    // the drift note's words on the same card.
    const refreshRow = () =>
      screen.queryByRole('button', { name: 'Edit the FY31 Focal grant' })
    await waitFor(() => expect(refreshRow()).toBeNull())

    await act(async () => {
      slow.resolve(SCHEDULE)
    })
    // The older load answers LAST and must not put the deleted grant back.
    expect(refreshRow()).toBeNull()
  })
})

describe('CompPage — snapshot cache (2026-08-27 spec §1)', () => {
  it('paints the events table instantly from a seeded snapshot and still revalidates', () => {
    setSnapshot('comp:events', EVENTS)
    // Never-resolving fetch: whatever is on screen came from the seed alone.
    vi.mocked(fetchEvents).mockReturnValue(new Promise(() => {}))
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><DetailPanelProvider><CompPage /></DetailPanelProvider></MemoryRouter>)
    expect(screen.getByText('raise letter')).toBeTruthy() // FY31's note
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    expect(screen.getByTestId('echart').getAttribute('data-categories')).toBe('Mar 2029,Mar 2030,Mar 2031')
    // A cached paint renders its chart still, and the revalidation still went out.
    expect(screen.getByTestId('echart').getAttribute('data-animate')).toBe('false')
    expect(vi.mocked(fetchEvents)).toHaveBeenCalledTimes(1)
  })

  it('seeds the vesting schedule from its own key', () => {
    setSnapshot('comp:events', EVENTS)
    setSnapshot('comp:schedule', {
      ...EMPTY_SCHEDULE,
      warnings: ['seeded-from-cache warning'],
    })
    vi.mocked(fetchVestingSchedule).mockReturnValue(new Promise(() => {}))
    render(<MemoryRouter initialEntries={['/comp?section=vesting']}><CompPage /></MemoryRouter>)
    expect(screen.getByText('seeded-from-cache warning')).toBeTruthy()
  })

  it('a changed revalidation payload updates the table and re-arms the chart', async () => {
    setSnapshot('comp:events', EVENTS)
    vi.mocked(fetchEvents).mockResolvedValue([REVIEW_FY30, REVIEW_FY31])
    render(<MemoryRouter initialEntries={['/comp?section=summary']}><CompPage /></MemoryRouter>)
    expect(screen.getByTestId('echart').getAttribute('data-categories')).toBe('Mar 2029,Mar 2030,Mar 2031')
    await waitFor(() =>
      expect(screen.getByTestId('echart').getAttribute('data-categories')).toBe('Mar 2029,Mar 2030'),
    )
    expect(screen.getByTestId('echart').getAttribute('data-animate')).toBe('true')
  })

  it('leaves the chart still when the revalidation payload is identical', async () => {
    setSnapshot('comp:events', EVENTS)
    render(<MemoryRouter initialEntries={['/comp?section=summary']}><CompPage /></MemoryRouter>)
    await waitFor(() => expect(fetchEvents).toHaveBeenCalledTimes(1))
    await act(async () => {})
    expect(screen.getByTestId('echart').getAttribute('data-animate')).toBe('false')
  })
})

// 2026-12-16 secondary tabs spec §5: the Vesting tab names the next vest day, in the app's one
// day label (no year inside the current one).
describe('CompPage — the Vesting tab’s badge (2026-12-16 secondary tabs §5)', () => {
  it('shows "next {day}" on Vesting, heard as the tab’s description', async () => {
    const year = currentYear()
    vi.mocked(fetchVestingSchedule).mockResolvedValue({ ...SCHEDULE, tiles: { ...SCHEDULE.tiles, next_vest: { vest_date: `${year}-03-17`, shares: 70, est_value: '4200.00' } } })
    render(<MemoryRouter initialEntries={['/comp?section=summary']}><CompPage /></MemoryRouter>)
    const tab = await screen.findByRole('tab', { name: 'Vesting', description: 'Next vest Mar 17' })
    expect(tab.querySelector('.local-section-badge')?.textContent).toBe('next Mar 17')
    expect(tab.querySelector('.local-section-badge')?.getAttribute('data-tone')).toBe('info')
  })

  it('shows no badge with no vest ahead, or while the schedule loads', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=summary']}><CompPage /></MemoryRouter>)
    await waitFor(() => expect(vi.mocked(fetchVestingSchedule)).toHaveBeenCalled())
    await screen.findByRole('tab', { name: 'Vesting' })
    expect(document.querySelector('.local-section-badge')).toBeNull()
    cleanup()
    vi.mocked(fetchVestingSchedule).mockReturnValue(new Promise(() => {}))
    render(<MemoryRouter initialEntries={['/comp?section=summary']}><CompPage /></MemoryRouter>)
    expect(screen.getByRole('tab', { name: 'Vesting' }).querySelector('.local-section-badge')).toBeNull()
  })
})
