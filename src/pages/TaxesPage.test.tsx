import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Link, MemoryRouter, useLocation, useNavigationType } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, invalidateForMutation } from '../api/client'
import type {
  FilingStatus,
  StatusFigure,
  TaxBracketsCloneOut,
  TaxBracketsOut,
  TaxInputsOut,
  TaxSummariesOut,
  TaxStatusOptions,
  TaxSummaryOut,
  TaxYearOut,
  TaxYearUpdate,
  WithholdingOut,
} from '../types/api'
import { clearSnapshots, setSnapshot } from '../api/snapshotCache'
import { setServerToday } from '../utils/productToday'
import { currentYear } from '../utils/months'
import { NavTaskCountsContext } from '../components/shell/navTasks'
import TaxesPage from './TaxesPage'
import DetailPanelProvider from '../components/details/DetailPanelProvider'
import { expectInDocumentOrder } from '../testing/domOrder'
import { installRealisticFocus } from '../testing/realisticFocus'
import { jointWins, missingFigures, noDateSingle, separateWins, unmarriedByDate } from '../testing/filingFixtures'
import { ConfirmProvider } from '../components/feedback/confirm'

// Page tests choose answers to discard questions; the year delete's question (the house confirm,
// asked over the year dialog) stays real so its focus behavior is exercised here as well as in
// TaxYearMenu's own tests.
vi.mock('../components/feedback/confirm', async (importOriginal) => {
  const original = await importOriginal<typeof import('../components/feedback/confirm')>()
  return {
    ...original,
    useConfirm: () => {
      const ask = original.useConfirm()
      return (options: import('../components/feedback/confirm').ConfirmOptions) =>
        options.title.startsWith('Delete tax year') ? ask(options) : Promise.resolve(window.confirm(options.title.startsWith('Apply ') ? (options.body as { props: { children: string } }).props.children : options.title))
    },
  }
})

// JURISDICTIONS (render order) stays real; every request is stubbed — including the
// withholding card's own, which the page mounts (unmocked, unlike the what-if one) whenever
// the selected year IS the current one.
vi.mock('../api/taxes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/taxes')>()),
  fetchTaxYears: vi.fn(),
  fetchTaxInputs: vi.fn(),
  fetchTaxBrackets: vi.fn(),
  fetchTaxSummary: vi.fn(),
  fetchAllTaxSummaries: vi.fn(),
  fetchWithholding: vi.fn(),
  fetchFilingComparison: vi.fn(),
  putTaxInputs: vi.fn(),
  putTaxInputsLogged: vi.fn(),
  putTaxBrackets: vi.fn(),
  patchTaxYear: vi.fn(),
  fetchStatusOptions: vi.fn(),
  cloneBrackets: vi.fn(),
  deleteTaxYear: vi.fn(),
}))
// The filing-status change is change-logged (2026-09-23 spec §W8): its Undo rides the standard
// toast and the activity log's undo endpoint.
const toast = vi.hoisted(() => ({ success: vi.fn(), info: vi.fn(), error: vi.fn() }))
vi.mock('../components/ToastProvider', () => ({ useToast: () => toast }))
vi.mock('../api/lifecycle', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/lifecycle')>()),
  undoBatch: vi.fn(),
}))
import { undoBatch } from '../api/lifecycle'
// echarts needs a real canvas and is NEVER rendered in jsdom (house law), so the wrapper
// the summary panel mounts is a marker div here. What the charts actually DRAW is pinned
// against the golden summaries in src/components/taxes/taxChartOptions.test.ts; this file
// only asks whether a chart is on screen — and, via the x-axis categories the marker
// carries, WHICH feed drew it. The async factory + dynamic import keeps the JSX runtime
// out of vi.mock's hoisted scope.
vi.mock('../components/EChart', async () => {
  const { createElement } = await import('react')
  return {
    default: ({
      option,
      ariaLabel,
      onClick,
    }: {
      option: { xAxis?: { data?: unknown[] } }
      ariaLabel?: string
      onClick?: (params: { name?: string }) => void
    }) =>
      createElement('div', {
        'data-testid': 'echart',
        // Every mount is a ChartCard now, and each one names what it draws (F11).
        'aria-label': ariaLabel,
        'data-categories': (option.xAxis?.data ?? []).join(','),
        // A click on the marker stands in for a click on the chart's FIRST category —
        // enough to walk the trend's drill-in door both ways without a canvas. Charts
        // given no handler (the waterfall) stay inert, like the real thing.
        onClick: () => onClick?.({ name: String((option.xAxis?.data ?? [])[0] ?? '') }),
      }),
  }
})
// The what-if card owns three feeds and a whole test file of its own (WhatIfPanel.test.tsx
// pins the URL grammar and its own year-keyed remount). Here it is a marker reporting the
// props the page hands it — which IS this page's whole contract with it — plus a door onto
// the Apply callback, and it keeps a card the page never opens from spending requests.
// What the marker's Apply door hands up — money by default; the unit test (§W10) swaps in a
// percent and a count. Reset before every test.
const whatIfApply = vi.hoisted(() => ({
  overrides: {} as Record<string, string | null>,
  changed: [] as { key: string; label: string; before: string; after: string; unit?: string }[],
}))
function resetWhatIfApply() {
  whatIfApply.overrides = { annual_salary: '210000' }
  whatIfApply.changed = [
    { key: 'annual_salary', label: 'Annual Salary', before: '188930.00', after: '210000.00' },
  ]
}
vi.mock('../components/taxes/WhatIfPanel', async () => {
  const { createElement } = await import('react')
  return {
    default: ({
      year,
      definitions,
      onApplyOverrides,
      applyError,
    }: {
      year: number
      applyError?: string | null
      definitions?: { key: string; label: string }[]
      onApplyOverrides?: (
        overrides: Record<string, string | null>,
        changed: { key: string; label: string; before: string; after: string; unit?: string }[],
      ) => void
    }) =>
      createElement(
        'div',
        {
          'data-testid': 'whatif-panel',
          'data-year': String(year),
          'data-defs': (definitions ?? []).map((d) => d.key).join(','),
        },
        createElement(
          'button',
          {
            type: 'button',
            onClick: () => onApplyOverrides?.(whatIfApply.overrides, whatIfApply.changed),
          },
          'Apply 1 override to 2024',
        ),
        applyError ? createElement('span', { role: 'alert' }, applyError) : null,
      ),
  }
})
import {
  cloneBrackets,
  deleteTaxYear,
  fetchAllTaxSummaries,
  fetchFilingComparison,
  fetchTaxBrackets,
  fetchTaxInputs,
  fetchTaxSummary,
  fetchTaxYears,
  fetchStatusOptions,
  fetchWithholding,
  patchTaxYear,
  putTaxBrackets,
  putTaxInputs,
  putTaxInputsLogged,
} from '../api/taxes'

// A promise this file settles by hand — the only way to hold two refreshes in flight at
// once and choose which one answers first.
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const year2023: TaxYearOut = {
  year: 2023, notes: null, input_count: 21, bracket_count: 42, filing_status: 'single',
}
const year2024: TaxYearOut = {
  year: 2024, notes: null, input_count: 21, bracket_count: 42, filing_status: 'single',
}
const year2025: TaxYearOut = {
  year: 2025, notes: null, input_count: 0, bracket_count: 42, filing_status: 'single',
}

function inputsFor(year: number): TaxInputsOut {
  return {
    year,
    // A single-status year: ONE person column, so the payload is shaped exactly as it was
    // before filing statuses existed (the server folds the primary's rows into it).
    filing_status: 'single',
    people: [{ id: 1, name: 'Alex' }],
    sections: [
      {
        section: 'ordinary_income',
        items: [
          {
            key: 'annual_salary', label: 'Annual Salary', sort_order: 10,
            is_derived: false, value: '200000.0000', suggested: null,
            unit: 'money', suggestion_source: null, formula: null,
            is_per_person: true, person_id: 1,
          },
        ],
      },
    ],
  }
}

function bracketsFor(year: number): TaxBracketsOut {
  return {
    year,
    filing_status: 'single',
    statuses_with_rows: ['single'],
    jurisdictions: {
      federal: [{ bracket_index: 1, rate: '0.1000', threshold: '0.00' }],
      state: [],
      medicare: [],
      social_security: [],
      disability: [],
      capital_gains: [],
    },
    people: [],
    per_person: [],
    figures: [],
    married_at_year_end: false,
  }
}

// The same year as the API answers it once it is filed jointly: the per-person key comes back
// once per person COLUMN, each stamped with its own person_id and value. The roster rides on
// the payload, so the page never asks for it separately.
function marriedInputsFor(year: number): TaxInputsOut {
  const single = inputsFor(year)
  const salary = single.sections[0].items[0]
  return {
    ...single,
    filing_status: 'married_joint',
    people: [
      { id: 1, name: 'Alex' },
      { id: 4, name: 'Sam' },
    ],
    sections: [
      {
        section: 'ordinary_income',
        items: [
          { ...salary, person_id: 1 },
          { ...salary, person_id: 4, value: '90000.0000' },
        ],
      },
    ],
  }
}

// A married year on a database with fewer than two people: ONE null column, which is the
// pre-household payload exactly.
function marriedNoRosterFor(year: number): TaxInputsOut {
  const single = inputsFor(year)
  return {
    ...single,
    filing_status: 'married_joint',
    people: [],
    sections: single.sections.map((section) => ({
      ...section,
      items: section.items.map((item) => ({ ...item, person_id: null })),
    })),
  }
}

// The clone answers with review flags too — the brackets editor reads them. This page only
// needs the year's tables back, so the flags are empty here; BracketsEditor.test.tsx is
// where they carry meaning.
function cloneFor(year: number): TaxBracketsCloneOut {
  return { ...bracketsFor(year), review_flags: { verbatim_ok: [], review: [] } }
}

function summaryFor(year: number): TaxSummaryOut {
  const income = { agi: '0.00', taxable_income: '0.00', tax: '0.00', effective_rate: null }
  const wage = { w2_income: '0.00', taxable_wages: '0.00', tax: '0.00', effective_rate: null }
  return {
    year,
    federal: income,
    state: income,
    medicare: wage,
    social_security: wage,
    disability: wage,
    capital_gains: {
      taxable_income: '0.00', gains_amount: '0.00', tax: '0.00', effective_rate: null,
    },
    totals: {
      gross_income: '500000.00',
      total_income: '500000.00',
      total_tax: '123456.78',
      take_home: '376543.22',
      effective_rate: '0.246914',
    },
    warnings: [],
  }
}

// The engine's REFUSAL payload, exactly as the router sends it: the year, its status, the
// tables it is waiting for, and NO numbers at all — every section is null on the wire
// (backend _missing_summary_out). TaxSummaryOut types the sections non-nullable so the
// pinned golden fixtures in taxChartOptions.test.ts / overviewChartOptions.test.ts keep
// compiling, so this fixture states the real shape through ONE deliberate cast — which is
// what makes the panel's guard below a real test rather than a fixture-shaped one.
function missingSummaryFor(year: number, missing: string[]): TaxSummaryOut {
  return {
    year,
    brackets_missing_for_status: missing,
    warnings: [
      `${year} is filed as married_joint and has no married_joint bracket table for: ` +
        missing.join(', '),
    ],
  } as unknown as TaxSummaryOut
}

// The withholding card's feed — the panel has a file of its own (WithholdingPanel.test.tsx),
// so this is the minimum that renders, with figures deliberately unlike every other fixture's
// so a tile of it can never be mistaken for one of the summary panel's.
function withholdingFor(year: number): WithholdingOut {
  const leg = { ytd: '2000.00', projected: '4000.00' }
  return {
    year,
    filing_status: 'single',
    liability_total: '5000.00',
    salary: leg,
    vest: {
      income_ytd: '0.00', income_projected: '0.00',
      supplemental_ytd: '0.00', supplemental_projected: '0.00',
      fica_ytd: '0.00', fica_projected: '0.00',
    },
    total: leg,
    balance_projected: '1000.00',
    checks_elapsed: 12,
    checks_total: 24,
    // A single filer: no partner leg, no surtax gap, no missing tables — the silences the
    // panel's own file exercises in full.
    partner_wages: null,
    partner_withheld_fed: null,
    partner_withheld_state: null,
    partner_source: 'entered',
    partner_salary: null,
    additional_medicare_gap: '0.00',
    brackets_missing_for_status: [],
    // No paystub rates entered, so no split — the panel's own file covers both states.
    jurisdictions: null,
    safe_harbor: null,
    warnings: [],
  }
}

// The engine's own sparse-year sentence: ENGINE_INPUT_KEYS in definition order, in ONE
// line (backend/app/services/tax_service.py MISSING_INPUTS_WARNING). It is rendered
// verbatim — the list IS the message. Two keys joined the engine's on 2026-09-09:
// interest_us_treasuries (spec 4b: California exempts it) and itemized_sec199a_div (spec
// 4h: the QBI deduction is below the line); the two DEDUCTION keys left it the same day
// (spec 4e), because with neither stored the engine says so on a line of its own.
const MISSING_KEYS_LINE =
  'missing inputs defaulted to 0: latest_w2_income, other_w2_income, stcg_total, ' +
  'stcg_standard, unqualified_dividends, unq_div_us_treasuries_etf, ' +
  'unq_div_state_exempt_pct, interest_total, interest_us_treasuries, other_income_1099, ' +
  'trad_401k_contributions, ' +
  'hsa_contributions, hsa_contributions_employer, capital_loss_deductions, ' +
  'other_pretax_deductions, itemized_sec199a_div, ' +
  'state_standard_deduction, state_exemption_credits, ltcg_total, ltcg_brokerage, ' +
  'qualified_dividends, other_capital_gains'

// Its companion (backend DEDUCTION_MISSING_WARNING): the one warning that is about the
// FIGURES rather than about the data behind them.
const DEDUCTION_WARNING =
  'No standard or itemized deduction entered for 2024 — federal tax is overstated'

// The tax inputs and the bracket cells are AmountInputs now, so a BLURRED box reads its
// formatted echo, not its raw state (spec §3.3): "999" shows as "$999.00", and a percent
// cell's "10" as "10%". Every `.value` pin below is on a box nothing has focused — the
// echo IS what the user sees — while the wire-body pins stay canonical plain decimals.
const salary = () => screen.getByLabelText('Annual Salary') as HTMLInputElement

// The server's status rules for a year (2026-09-23 spec §W8): Alex alone on a single or MFS
// return, Alex and Sam on a joint one; the year has single tables only, so both married
// statuses would refuse it.
function statusOptionsFor(year: number, current: TaxYearOut['filing_status']): TaxStatusOptions {
  const alex = { id: 1, name: 'Alex' }
  const married = ['federal', 'state', 'medicare', 'social_security', 'disability', 'capital_gains']
  return {
    year,
    current,
    // 2024 is not the year the Will I owe? card answers for: nobody's withholding moves.
    options: [
      {
        status: 'single',
        label: 'Single',
        people: [alex],
        tables_missing: [],
        computable: true,
        withholding_people: [],
      },
      {
        status: 'married_joint',
        label: 'Married filing jointly',
        people: [alex, { id: 2, name: 'Sam' }],
        tables_missing: married,
        computable: false,
        withholding_people: [],
      },
      {
        status: 'married_separate',
        label: 'Married filing separately',
        people: [alex],
        tables_missing: married,
        computable: false,
        withholding_people: [],
      },
    ],
  }
}
const saveInputs = () => screen.getByRole('button', { name: /save inputs/i }) as HTMLButtonElement
const deleteYearButton = () => { openYearManagement(); return screen.getByRole('button', { name: /^Delete (year|\d{4})…$/ }) as HTMLButtonElement }
// The one question the delete door asks — worded for a row of tables nobody can get back, and
// (2026-12-07 filing-status spec §6.1) for the deductions & credits the delete takes with them.
const DELETE_2024_CONFIRM =
  'All of its inputs, brackets and deductions & credits will be deleted. This cannot be undone.'
// The trend chart is found through its own card, never by chart index: the marginal
// ladder mounts a marker too, and the 2026-08-31 reorder moved the card — position is
// not identity. The heading swaps to "Tax breakdown — YYYY" while a year is drilled, so
// the matcher accepts both faces of the same card.
const trendCard = () =>
  screen
    .getByText('Tax composition by year')
    .closest('.card') as HTMLElement
const trendChart = () => within(trendCard()).getAllByTestId('echart')[0]
const trendCategories = () => trendChart().getAttribute('data-categories')

// The per-jurisdiction table's OWN scope. Several cards on this page render a node that
// reads exactly like one of its row labels — InputsForm heads a section "Capital gains"
// (SECTION_LABELS), and BracketsEditor heads its tables "Federal brackets" — so a bare
// screen.getByText('Capital gains').closest('tr') is one fixture field away from resolving
// against somebody else's heading and asserting on the wrong row (or on none). Scoping to
// the table makes the pins say what they mean.
const jurisdictionTable = () =>
  within(screen.getByText('By jurisdiction').closest('.tax-jurisdiction-detail') as HTMLElement)

// The unsaved-work guard is a window.confirm; "yes" is the default so only the tests that
// are ABOUT the guard have to think about it.
const confirmSpy = vi.spyOn(window, 'confirm')

// The URL as the router holds it — the deep-link tests below pin that this page READS the
// what-if params and never rewrites them (a reload re-seeding the same leg is honest).
function LocationProbe() {
  const location = useLocation()
  // PUSH vs REPLACE: the drill-param convention is replace, so Back leaves the page rather
  // than walking every year the user looked at.
  const navigationType = useNavigationType()
  return (
    <>
      <span data-testid="location">{`${location.pathname}${location.search}`}</span>
      <span data-testid="nav-type">{navigationType}</span>
      {/* A door for the in-page navigate the assistant's what-if link is: /taxes is already
          mounted, so the year has to move without a remount. */}
      <Link to="/taxes?year=2024">go 2024</Link>
    </>
  )
}
const navType = () => screen.getByTestId('nav-type').textContent

// Every render goes through a router: the page reads the what-if deep-link params with
// useSearchParams, which is not optional about its router. `withDialogs` adds the app's dialog
// layer, nested as App.tsx nests it: New tax year… and the filing status's Change… open in it
// (2026-12-09 dialog surfaces spec §4 #16–#17). Opt-in: under it a chart selection opens a dialog
// too, which the trend's own tests here do not expect.
const renderPage = (entry = '/taxes', { withDialogs = false }: { withDialogs?: boolean } = {}) =>
  render(
    <MemoryRouter initialEntries={[entry]}>
      <ConfirmProvider>
        {withDialogs ? <DetailPanelProvider><TaxesPage /></DetailPanelProvider> : <TaxesPage />}
      </ConfirmProvider>
      <LocationProbe />
    </MemoryRouter>,
  )

beforeEach(() => {
  vi.mocked(putTaxInputsLogged).mockImplementation(async (year, body) => ({ data: await putTaxInputs(year, body), batchId: "inputs-batch" }))
  clearSnapshots()
  vi.mocked(fetchTaxYears).mockResolvedValue([year2023, year2024])
  vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => inputsFor(year))
  vi.mocked(fetchTaxBrackets).mockImplementation(async (year: number) => bracketsFor(year))
  vi.mocked(fetchTaxSummary).mockImplementation(async (year: number) => summaryFor(year))
  // The panel's own feed. Empty by default so no test's pins can collide with a trend
  // year's numbers; the tests that are ABOUT the trend fill it in.
  vi.mocked(fetchAllTaxSummaries).mockResolvedValue({ years: [] })
  vi.mocked(fetchWithholding).mockImplementation(async (year: number) => withholdingFor(year))
  // The Filing status view's feed (2026-12-07 filing-status spec §12): a Single year with no
  // marriage date, which recommends Single — the year's own status — so no test meets a Summary
  // note it did not ask for.
  vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => noDateSingle(year))
  vi.mocked(cloneBrackets).mockImplementation(async (year: number) => cloneFor(year))
  vi.mocked(putTaxInputs).mockImplementation(async (year: number) => inputsFor(year))
  vi.mocked(putTaxBrackets).mockImplementation(async (year: number) => bracketsFor(year))
  vi.mocked(deleteTaxYear).mockResolvedValue(undefined)
  // The echo is authoritative: the selector reads the SERVER's status, never the button
  // that was pressed.
  vi.mocked(patchTaxYear).mockImplementation(async (year: number, body: TaxYearUpdate) => ({
    year: { year, notes: null, input_count: 21, bracket_count: 42, filing_status: body.filing_status },
    batchId: 'batch-status',
  }))
  vi.mocked(fetchStatusOptions).mockImplementation(async (year: number) =>
    statusOptionsFor(year, 'single'),
  )
  vi.mocked(undoBatch).mockResolvedValue({} as Awaited<ReturnType<typeof undoBatch>>)
  confirmSpy.mockReturnValue(true)
  resetWhatIfApply()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  // clearAllMocks keeps what a test queued with mock…Once (Vitest 3.2), so one that fails early
  // would hand its deferreds to the next, and one failure would read as several. A reset drops
  // them; the beforeEach above sets every implementation (and the confirm's answer) again.
  for (const mock of [
    fetchTaxYears,
    fetchTaxInputs,
    fetchTaxBrackets,
    fetchTaxSummary,
    fetchAllTaxSummaries,
    fetchWithholding,
    fetchFilingComparison,
    fetchStatusOptions,
    putTaxInputs,
    putTaxInputsLogged,
    putTaxBrackets,
    patchTaxYear,
    cloneBrackets,
    deleteTaxYear,
    undoBatch,
  ]) {
    vi.mocked(mock).mockReset()
  }
  confirmSpy.mockReset()
  // Typed-but-unsaved work is mirrored to sessionStorage (§W9): no test inherits a draft.
  sessionStorage.clear()
})

describe('TaxesPage — unsaved edits survive (2026-09-23 spec §W9)', () => {
  const DRAFT_2024 = 'finance-tax-inputs-draft:2024'

  it('asks the browser to hold a reload or a closed tab only while a form holds unsaved work', async () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    try {
      renderPage('/taxes?section=inputs')
      await readyInputs()
      const registered = () => add.mock.calls.filter(([type]) => type === 'beforeunload')
      expect(registered()).toHaveLength(0)

      fireEvent.change(salary(), { target: { value: '$999,000' } })
      await waitFor(() => expect(registered()).toHaveLength(1))
      // The handler says "stay": the browser's own "Leave site?" prompt, nothing custom.
      const handler = registered()[0][1] as (event: BeforeUnloadEvent) => void
      const event = { preventDefault: vi.fn(), returnValue: undefined } as unknown as BeforeUnloadEvent
      handler(event)
      expect(event.preventDefault).toHaveBeenCalledTimes(1)
      // Engines that predate preventDefault() on this event ask only when returnValue is set.
      expect(event.returnValue).toBe('')

      // Saved: nothing would be lost, so nothing holds the browser any more.
      fireEvent.click(screen.getByRole('button', { name: /save inputs/i }))
      await waitFor(() =>
        expect(remove.mock.calls.some(([type, fn]) => type === 'beforeunload' && fn === handler)).toBe(
          true,
        ),
      )
    } finally {
      add.mockRestore()
      remove.mockRestore()
    }
  })

  it('an accepted “Discard unsaved changes?” forgets the year’s drafts; a declined one keeps them', async () => {
    renderPage('/taxes?section=inputs')
    await readyInputs()
    fireEvent.change(salary(), { target: { value: '$999,000' } })
    await waitFor(() => expect(sessionStorage.getItem(DRAFT_2024)).not.toBeNull())
    sessionStorage.setItem(
      'finance-tax-brackets-draft:2024:married_joint',
      JSON.stringify({ loaded: {}, edited: { federal: [] } }),
    )

    confirmSpy.mockReturnValueOnce(false)
    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    expect(sessionStorage.getItem(DRAFT_2024)).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    expect(confirmSpy).toHaveBeenLastCalledWith('Discard unsaved changes for 2024?')
    // Discarded on purpose: coming back to 2024 must not resurrect it.
    await waitFor(() => expect(sessionStorage.getItem(DRAFT_2024)).toBeNull())
    expect(sessionStorage.getItem('finance-tax-brackets-draft:2024:married_joint')).toBeNull()
  })

  it('comes back after leaving the page: a fresh mount restores the typing, with the note', async () => {
    const first = renderPage('/taxes?section=inputs')
    await readyInputs()
    fireEvent.change(salary(), { target: { value: '$999,000' } })
    await waitFor(() => expect(sessionStorage.getItem(DRAFT_2024)).not.toBeNull())
    // A route change unmounts the page without asking anything (no router guard exists).
    first.unmount()
    clearSnapshots()

    renderPage('/taxes?section=inputs')
    await waitFor(() => expect(salary().value).toBe('$999,000.00'))
    expect(
      screen.getByText('Restored unsaved tax inputs for 2024 — they are not saved yet.'),
    ).toBeTruthy()
  })

  it('an Apply that rewrites the inputs forgets their draft, so the remount reports nothing lost', async () => {
    const echo = inputsFor(2024)
    echo.sections[0].items[0].value = '210000.0000'
    vi.mocked(putTaxInputs).mockResolvedValue(echo)
    renderPage('/taxes?section=inputs')
    await readyInputs()
    fireEvent.change(salary(), { target: { value: '$999,000' } })
    await waitFor(() => expect(sessionStorage.getItem(DRAFT_2024)).not.toBeNull())

    fireEvent.click(screen.getByRole('tab', { name: 'What-if' }))
    // The confirm names the discard ("…, discarding its unsaved edits"), and it was accepted.
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 override to 2024' }))
    await waitFor(() => expect(vi.mocked(putTaxInputs)).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    await waitFor(() => expect(salary().value).toBe('$210,000.00'))
    expect(screen.queryByText(/were discarded: the saved values changed/)).toBeNull()
    await waitFor(() => expect(sessionStorage.getItem(DRAFT_2024)).toBeNull())
  })
})

// The page reads the SERVER's year (2026-09-23 spec §W11): on New Year's Eve evening in Pacific
// time the browser still says Dec 31 while the product clock — the only year the Will I owe?
// endpoint answers — has already turned. setup.ts forgets the server day after every test.
describe('TaxesPage — the server’s year (2026-09-23 spec §W11)', () => {
  const row = (year: number): TaxYearOut => ({
    year, notes: null, input_count: 21, bracket_count: 42, filing_status: 'single',
  })
  const newYearEve = () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 31, 23, 30)) // the browser: Dec 31, 23:30 local
    setServerToday('2027-01-01') // the server: Jan 1
  }
  afterEach(() => vi.useRealTimers())

  it('mounts Will I owe? for the server’s new year when that tax year exists', async () => {
    newYearEve()
    vi.mocked(fetchTaxYears).mockResolvedValue([row(2026), row(2027)])
    renderPage('/taxes?section=summary')
    expect(await screen.findByText('Will I owe? — 2027')).toBeTruthy()
    await waitFor(() => expect(vi.mocked(fetchWithholding)).toHaveBeenCalledWith(2027))
    expect(vi.mocked(fetchWithholding)).not.toHaveBeenCalledWith(2026)
  })

  it('mounts no card on the browser’s year once the server’s year has turned', async () => {
    newYearEve()
    vi.mocked(fetchTaxYears).mockResolvedValue([row(2026)])
    renderPage('/taxes?section=summary')
    await readyInputs()
    // 2026 is no longer the product year: its withholding GET would be refused (422).
    expect(screen.queryByText(/will i owe/i)).toBeNull()
    expect(vi.mocked(fetchWithholding)).not.toHaveBeenCalled()
  })

  it('offers the server’s year as the first year to create on an empty database', async () => {
    newYearEve()
    vi.mocked(fetchTaxYears).mockResolvedValue([])
    renderPage('/taxes?section=summary', { withDialogs: true })
    await screen.findByText(/no tax years yet/i)
    fireEvent.click(screen.getByRole('button', { name: 'New tax year…' }))
    const dialog = screen.getByRole('dialog', { name: 'New tax year' })
    expect((within(dialog).getByLabelText('New year') as HTMLInputElement).value).toBe('2027')
  })
})

describe('TaxesPage — frame', () => {
  it('renders its title row through PageFrame, not a hand-rolled page header', async () => {
    renderPage('/taxes?section=summary')
    await readyInputs()

    expect(screen.getByRole('heading', { level: 1, name: 'Taxes' })).toBeTruthy()
    // The shell owns the title row now — the page's own header markup is gone.
    expect(document.querySelector('.page-header')).toBeNull()
    expect(document.querySelector('.page-frame-header')).toBeTruthy()
  })

  it('paints the frame ghost — two cards, NO tile row — while the year LIST is in flight', () => {
    // Never answers: the first list load is the page's own lifecycle, and it is the only
    // thing this page ever paints a full-page ghost for.
    vi.mocked(fetchTaxYears).mockReturnValue(new Promise(() => {}))
    renderPage('/taxes?section=summary')

    expect(screen.getByText('Loading…')).toBeTruthy()
    // tiles: 0 — this page has no KPI row to ghost, so it must not draw one.
    expect(document.querySelector('.page-skeleton .kpi-row')).toBeNull()
    expect(document.querySelectorAll('.page-skeleton .card')).toHaveLength(2)
    // ...and the body is not up yet: a year list nobody has seen has no chips and no form.
    expect(screen.queryByLabelText('New year')).toBeNull()
  })

  it('dims the year being loaded without taking the chips that switch it out of reach', async () => {
    const pending = deferred<TaxInputsOut>()
    vi.mocked(fetchTaxInputs)
      .mockResolvedValueOnce(inputsFor(2024))
      .mockReturnValueOnce(pending.promise)
    renderPage('/taxes?section=summary')
    await readyInputs()

    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledTimes(2))

    // The editors fade — and .taxes-page's own pointer-events rule rides that class, so
    // they stop taking keystrokes the arriving payload is about to replace...
    expect(screen.getByLabelText('Annual Salary').closest('.loading-dim.is-loading')).toBeTruthy()
    // ...while the chips that switch years, and the new-year box, stay live. A page-wide
    // dim would put both behind pointer-events: none for the length of every load.
    expect(
      screen.getByRole('button', { name: '2024' }).closest('.loading-dim.is-loading'),
    ).toBeNull()
    expect(newYearInput().closest('.loading-dim.is-loading')).toBeNull()
  })
})

describe('TaxesPage', () => {
  it('renders a chip per tax year and loads the latest', async () => {
    renderPage('/taxes?section=summary')
    await screen.findByRole('button', { name: '2024' })
    expect(screen.getByRole('button', { name: '2023' })).toBeTruthy()
    // Latest year wins on arrival — the sheet's rightmost column.
    expect((screen.getByRole('button', { name: '2024' }) as HTMLButtonElement).getAttribute('aria-pressed')).toBe('true')
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2024))
    // The status is ALWAYS named: the brackets GET defaults to 'single' server-side rather
    // than to the year's own status, so an omitted argument would be a silent wrong answer.
    expect(vi.mocked(fetchTaxBrackets)).toHaveBeenCalledWith(2024, 'single')
    expect(vi.mocked(fetchTaxSummary)).toHaveBeenCalledWith(2024)
    // The summary panel's tiles render SERVER numbers — nothing is re-derived here.
    expect(await screen.findByText('$123,456.78')).toBeTruthy()
    expect(screen.getByText('$376,543.22')).toBeTruthy()
  })

  it('reloads inputs, brackets and summary on a year switch — and not on a re-click', async () => {
    renderPage('/taxes?section=summary')
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2024))

    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2023))
    expect(vi.mocked(fetchTaxBrackets)).toHaveBeenCalledWith(2023, 'single')
    expect(vi.mocked(fetchTaxSummary)).toHaveBeenCalledWith(2023)
    expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetchTaxSummary)).toHaveBeenCalledTimes(2)

    // Clicking the SELECTED chip must not refetch (MonthlyUpdatePage's same-month lesson).
    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledTimes(2))
    expect(vi.mocked(fetchTaxBrackets)).toHaveBeenCalledTimes(2)
  })

  it('creates a year by cloning the latest brackets, then reloads years and selects it', async () => {
    vi.mocked(fetchTaxYears)
      .mockResolvedValueOnce([year2023, year2024])
      .mockResolvedValueOnce([year2023, year2024, year2025])
    renderPage('/taxes?section=summary')
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2024))

    // Default = latest + 1.
    expect(newYearInput().value).toBe('2025')
    fireEvent.click(createYearButton())

    await waitFor(() => expect(vi.mocked(cloneBrackets)).toHaveBeenCalledWith(2025, 2024))
    // Reload the year list, then jump to the new year.
    await waitFor(() => expect(vi.mocked(fetchTaxYears)).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2025))
    expect(await screen.findByRole('button', { name: '2025' })).toBeTruthy()
  })

  it('surfaces a clone 409 inline and stays on the current year', async () => {
    vi.mocked(cloneBrackets).mockRejectedValue(
      new ApiError('tax year 2025 already has 42 brackets', 409),
    )
    renderPage('/taxes?section=summary')
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2024))

    fireEvent.click(createYearButton())
    expect(await screen.findByText('tax year 2025 already has 42 brackets')).toBeTruthy()
    // No jump: the year list never changed.
    expect(vi.mocked(fetchTaxYears)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledTimes(1)
  })

  it('keeps a created year on screen when the list reload fails, and reconciles on Retry', async () => {
    vi.mocked(fetchTaxYears)
      .mockResolvedValueOnce([year2023, year2024])
      .mockRejectedValueOnce(new ApiError('years unavailable', 503))
      .mockResolvedValue([year2023, year2024, year2025])
    renderPage('/taxes?section=summary')
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2024))

    fireEvent.click(createYearButton())
    await waitFor(() => expect(vi.mocked(cloneBrackets)).toHaveBeenCalledWith(2025, 2024))

    // The clone SUCCEEDED, so this failure belongs to the main banner — the one with a
    // Retry. Under the create form the only affordance left is a Create that now 409s.
    // Years ARE on screen (the optimistic chip), so this is the frame's stale line.
    expect(await screen.findByText(/Couldn't load the tax years/)).toBeTruthy()
    // And the year exists, so the page is on it: optimistically, with placeholder counts.
    const chip = await screen.findByRole('button', { name: '2025' })
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    expect(chip.getAttribute('title')).toBe('0 inputs · 0 brackets')
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2025))
    // 2025's payloads arriving must NOT clear the banner underneath them — the two
    // requests are in flight together, and only one of them failed.
    expect(await screen.findByText('$123,456.78')).toBeTruthy()
    expect(screen.getByText(/Couldn't load the tax years/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(vi.mocked(fetchTaxYears)).toHaveBeenCalledTimes(3))
    await waitFor(() => expect(screen.queryByText(/Couldn't load the tax years/)).toBeNull())
    // Reconciled: the server's counts replace the placeholder.
    expect(screen.getByRole('button', { name: '2025' }).getAttribute('title')).toBe(
      '0 inputs · 42 brackets',
    )
  })

  it('shows ONLY the banner when the first year-list load fails', async () => {
    vi.mocked(fetchTaxYears).mockRejectedValueOnce(new ApiError('years unavailable', 503))
    renderPage('/taxes?section=summary')

    // No years, so the failure is the FRAME's: an assertive banner and nothing behind it.
    expect(await screen.findByText("Couldn't load the tax years — the server had a problem (HTTP 503)")).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain("Couldn't load the tax years")
    expect(screen.queryByLabelText('New year')).toBeNull()
    // A load that never came back knows nothing about whether the database is empty.
    expect(screen.queryByText(/no tax years yet/i)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('button', { name: '2024' })).toBeTruthy()
    expect(screen.queryByText(/no tax years yet/i)).toBeNull()
  })

  it('asks before a year switch that would discard typed work', async () => {
    confirmSpy.mockReturnValue(false)
    renderPage('/taxes?section=inputs')
    await readyInputs()
    fireEvent.change(salary(), { target: { value: '999' } })

    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    expect(confirmSpy).toHaveBeenCalledWith('Discard unsaved changes for 2024?')
    // Declined: nothing was refetched and nothing was lost.
    expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledTimes(1)
    expect(salary().value).toBe('$999.00')

    confirmSpy.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2023))
    // A REAL switch remounts the editors, which is what discards the work.
    await waitFor(() => expect(salary().value).toBe('$200,000.00'))
  })

  it('asks before creating a year that would discard typed work', async () => {
    confirmSpy.mockReturnValue(false)
    renderPage('/taxes?section=inputs')
    await readyInputs()
    fireEvent.change(salary(), { target: { value: '999' } })

    fireEvent.change(newYearInput(), { target: { value: '2026' } })
    fireEvent.click(createYearButton())
    expect(confirmSpy).toHaveBeenCalledWith('Discard unsaved changes for 2024?')
    // Declined BEFORE the request: no year was created, nothing was lost.
    expect(vi.mocked(cloneBrackets)).not.toHaveBeenCalled()
    expect(vi.mocked(putTaxInputs)).not.toHaveBeenCalled()
    expect(salary().value).toBe('$999.00')
  })

  it('keeps typed work across a same-year reload', async () => {
    vi.mocked(fetchTaxSummary)
      .mockResolvedValueOnce(summaryFor(2024))
      .mockRejectedValueOnce(new ApiError('totals unavailable', 500))
    renderPage('/taxes?section=inputs')
    await readyInputs()
    fireEvent.change(salary(), { target: { value: '4242' } })

    // A BRACKETS save moves the totals; that refresh failing is what puts a Retry on
    // screen without touching the inputs form.
    fireEvent.click(screen.getByRole('tab', { name: 'Tax tables' }))
    fireEvent.change(screen.getByLabelText('Federal bracket 1 rate (%)'), { target: { value: '11' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Federal brackets' }))
    expect(await screen.findByText('totals unavailable')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(confirmSpy).toHaveBeenCalledWith('Discard unsaved changes for 2024?')
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledTimes(2))
    // Same year, so the editors were never remounted and their state seeds from a
    // useState initializer — the replaced payload cannot reach into it.
    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    expect(salary().value).toBe('$4,242.00')
  })

  it('lets only the newest totals refresh land', async () => {
    const slow = deferred<TaxSummaryOut>()
    const fast = deferred<TaxSummaryOut>()
    const older = summaryFor(2024)
    older.totals.total_tax = '11.11'
    const newer = summaryFor(2024)
    newer.totals.total_tax = '22.22'
    vi.mocked(fetchTaxSummary)
      .mockResolvedValueOnce(summaryFor(2024)) // the initial load
      .mockReturnValueOnce(slow.promise) // the first save's refresh
      .mockReturnValueOnce(fast.promise) // the second save's
    renderPage('/taxes?section=inputs')
    await readyInputs()

    fireEvent.change(salary(), { target: { value: '210000' } })
    fireEvent.click(saveInputs())
    await waitFor(() => expect(vi.mocked(fetchTaxSummary)).toHaveBeenCalledTimes(2))

    fireEvent.change(salary(), { target: { value: '220000' } })
    await waitFor(() => expect(saveInputs().getAttribute('aria-disabled') === 'true').toBe(false))
    fireEvent.click(saveInputs())
    await waitFor(() => expect(vi.mocked(fetchTaxSummary)).toHaveBeenCalledTimes(3))

    fast.resolve(newer)
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    expect(await screen.findByText('$22.22')).toBeTruthy()
    // The older refresh answers LAST and must not roll the totals back to its snapshot.
    await act(async () => {
      slow.resolve(older)
    })
    expect(screen.queryByText('$11.11')).toBeNull()
    expect(screen.getByText('$22.22')).toBeTruthy()
  })

  it('never banners a totals refresh that a year switch has outlived', async () => {
    const pending = deferred<TaxSummaryOut>()
    vi.mocked(fetchTaxSummary)
      .mockResolvedValueOnce(summaryFor(2024))
      .mockReturnValueOnce(pending.promise)
    renderPage('/taxes?section=inputs')
    await readyInputs()

    fireEvent.change(salary(), { target: { value: '210000' } })
    fireEvent.click(saveInputs())
    await waitFor(() => expect(vi.mocked(fetchTaxSummary)).toHaveBeenCalledTimes(2))

    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2023))

    await act(async () => {
      pending.reject(new ApiError('totals unavailable', 500))
    })
    // The failure belongs to a year nobody is looking at.
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('refreshes the totals AND the chip counts after a save', async () => {
    renderPage('/taxes?section=inputs')
    await readyInputs()
    expect(vi.mocked(fetchTaxSummary)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetchTaxYears)).toHaveBeenCalledTimes(1)

    fireEvent.change(salary(), { target: { value: '210000' } })
    fireEvent.click(saveInputs())

    // The engine's answer moved, so the totals line is refetched...
    await waitFor(() => expect(vi.mocked(fetchTaxSummary)).toHaveBeenCalledTimes(2))
    expect(vi.mocked(fetchTaxSummary)).toHaveBeenLastCalledWith(2024)
    // ...and so are the input/bracket counts the chips carry.
    await waitFor(() => expect(vi.mocked(fetchTaxYears)).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('button', { name: '2024' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('drops a bracket save that echoes after a year switch', async () => {
    const pending = deferred<TaxBracketsOut>()
    vi.mocked(putTaxBrackets).mockReturnValueOnce(pending.promise)
    renderPage('/taxes?section=tables')
    await screen.findByLabelText('Federal bracket 1 rate (%)')

    fireEvent.change(screen.getByLabelText('Federal bracket 1 rate (%)'), { target: { value: '11' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Federal brackets' }))
    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    await waitFor(() => expect(vi.mocked(fetchTaxBrackets)).toHaveBeenCalledWith(2023, 'single'))
    await waitFor(() => expect(vi.mocked(fetchTaxSummary)).toHaveBeenCalledTimes(2))

    // 2024's echo, landing on 2023's page.
    const stale = bracketsFor(2024)
    stale.jurisdictions.federal = [{ bracket_index: 1, rate: '0.9900', threshold: '0.00' }]
    await act(async () => {
      pending.resolve(stale)
    })

    expect(screen.getByRole('button', { name: '2023' }).getAttribute('aria-pressed')).toBe('true')
    // 2023's table is untouched — and no totals refetch was spent on the year that is gone.
    const rate = screen.getByLabelText('Federal bracket 1 rate (%)') as HTMLInputElement
    expect(rate.value).toBe('10%')
    expect(vi.mocked(fetchTaxSummary)).toHaveBeenCalledTimes(2)
  })

  it('answers an out-of-range year itself rather than leaving it to the browser', async () => {
    renderPage('/taxes?section=summary')
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2024))

    const input = newYearInput()
    // A native bubble is worded by the engine, sits outside the page's error vocabulary
    // and never lets this code run at all.
    expect(input.closest('form')?.hasAttribute('novalidate')).toBe(true)

    fireEvent.change(input, { target: { value: '3025' } })
    fireEvent.click(createYearButton())
    expect(screen.getByText('Enter a year between 1900 and 2100')).toBeTruthy()
    expect(vi.mocked(cloneBrackets)).not.toHaveBeenCalled()
  })

  it('retires the create error when the user moves on', async () => {
    vi.mocked(cloneBrackets).mockRejectedValue(
      new ApiError('tax year 2025 already has 42 brackets', 409),
    )
    renderPage('/taxes?section=summary')
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2024))

    fireEvent.click(createYearButton())
    expect(await screen.findByText('tax year 2025 already has 42 brackets')).toBeTruthy()

    // The sentence is about the year that WAS in the box.
    fireEvent.change(newYearInput(), { target: { value: '2026' } })
    expect(screen.queryByText('tax year 2025 already has 42 brackets')).toBeNull()

    fireEvent.click(createYearButton())
    expect(await screen.findByText('tax year 2025 already has 42 brackets')).toBeTruthy()
    // Navigating away answers it too — it has nothing to say about 2023.
    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    await waitFor(() =>
      expect(screen.queryByText('tax year 2025 already has 42 brackets')).toBeNull(),
    )
  })

  it('offers the new-year form on a fresh database with no years', async () => {
    const thisYear = new Date().getFullYear()
    vi.mocked(fetchTaxYears)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { year: thisYear, notes: null, input_count: 0, bracket_count: 0, filing_status: 'single' },
      ])
    renderPage('/taxes?section=summary')

    expect(await screen.findByText(/no tax years yet/i)).toBeTruthy()
    expect(newYearInput().value).toBe(String(thisYear))
    expect(vi.mocked(fetchTaxInputs)).not.toHaveBeenCalled()

    fireEvent.click(createYearButton())
    // Nothing to clone FROM: the empty inputs PUT is what auto-creates the tax_years row.
    await waitFor(() => expect(vi.mocked(putTaxInputs)).toHaveBeenCalledWith(thisYear, { values: {} }))
    expect(vi.mocked(cloneBrackets)).not.toHaveBeenCalled()
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(thisYear))
  })

  // --- AmountInput adoption: entry scopes and the wire boundary -------------------------

  it('canonicalizes spreadsheet-formatted entry into both PUT bodies', async () => {
    renderPage('/taxes?section=inputs')
    await readyInputs()

    // A jsdom click never blurs, so the blur-time canonicalization never runs here: the
    // wire boundary in submit() is the only thing between "$210,000" and a Decimal column.
    fireEvent.change(salary(), { target: { value: '$210,000' } })
    fireEvent.click(saveInputs())
    await waitFor(() =>
      expect(vi.mocked(putTaxInputs)).toHaveBeenCalledWith(2024, {
        values: { annual_salary: '210000' },
      }),
    )

    // Same boundary in the bracket editor, which canonicalizes BEFORE it validates — so
    // "$0" is judged as the 0 first threshold the API demands, not refused as a shape.
    fireEvent.click(screen.getByRole('tab', { name: 'Tax tables' }))
    fireEvent.change(screen.getByLabelText('Federal bracket 1 threshold'), {
      target: { value: '$0' },
    })
    fireEvent.change(screen.getByLabelText('Federal bracket 1 rate (%)'), {
      target: { value: '12' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Federal brackets' }))
    await waitFor(() =>
      expect(vi.mocked(putTaxBrackets)).toHaveBeenCalledWith(2024, {
        filing_status: 'single',
        jurisdictions: { federal: [{ rate: '0.12', threshold: '0' }] },
      }),
    )
  })

  it('lands on the form primary from the last cell, and saves on Ctrl+Enter', async () => {
    renderPage('/taxes?section=inputs')
    await readyInputs()
    fireEvent.change(salary(), { target: { value: '210000' } })

    // The scope preventDefaults Enter, so it never implicit-submits; on the LAST cell it
    // hands focus to the form's primary instead. This page fixture holds ONE line item, so
    // that cell is both first and last — the multi-cell walk across sections is pinned in
    // InputsForm.test.tsx, against a fixture with four items in three sections.
    act(() => salary().focus())
    fireEvent.keyDown(salary(), { key: 'Enter' })
    expect(document.activeElement).toBe(saveInputs())
    expect(vi.mocked(putTaxInputs)).not.toHaveBeenCalled()

    // Ctrl+Enter from inside a cell is what preserves the old save habit.
    act(() => salary().focus())
    fireEvent.keyDown(salary(), { key: 'Enter', ctrlKey: true })
    await waitFor(() => expect(vi.mocked(putTaxInputs)).toHaveBeenCalledTimes(1))
  })

  it('walks a bracket row on Enter and stops at the Save of that jurisdiction', async () => {
    renderPage('/taxes?section=tables')
    const rate = await screen.findByLabelText('Federal bracket 1 rate (%)')
    const threshold = screen.getByLabelText('Federal bracket 1 threshold')

    act(() => rate.focus())
    fireEvent.keyDown(rate, { key: 'Enter' })
    expect(document.activeElement).toBe(threshold)

    // Last cell of THIS scope: each jurisdiction is its own form, so the walk ends on
    // Federal's Save rather than wandering into the next table's rows.
    fireEvent.keyDown(threshold, { key: 'Enter' })
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Save Federal brackets' }),
    )
    expect(vi.mocked(putTaxBrackets)).not.toHaveBeenCalled()
  })

  // --- the summary panel (Task 7) ------------------------------------------------------

  it('renders the totals as stat tiles beside the waterfall and the trend', async () => {
    vi.mocked(fetchAllTaxSummaries).mockResolvedValue({
      years: [summaryFor(2023), summaryFor(2024)],
    })
    renderPage('/taxes?section=summary')

    expect(await screen.findByText('$123,456.78')).toBeTruthy() // total tax
    expect(screen.getByText('Gross income')).toBeTruthy()
    expect(screen.getByText('$500,000.00')).toBeTruthy()
    expect(screen.getByText('Total tax')).toBeTruthy()
    expect(screen.getByText('Take-home')).toBeTruthy()
    expect(screen.getByText('$376,543.22')).toBeTruthy()
    // All four tiles share one size: the hero treatment belongs to pages with ONE
    // headline figure, and here it made take-home shout over its own row.
    expect(
      screen.getByText('$376,543.22').closest('.stat-tile')!.className,
    ).not.toContain('stat-tile-hero')
    expect(screen.getByText('Effective rate')).toBeTruthy()
    // The server's 6dp rate, rendered by format.ts and never recomputed from the tiles.
    expect(screen.getByText('24.7%')).toBeTruthy()
    // Two charts: this year's waterfall and the all-years trend.
    await waitFor(() => expect(screen.getAllByTestId('echart')).toHaveLength(2))
    // Both mount through ChartCard: the house sentence (F11) and the export row (F12).
    expect(screen.getByLabelText(/Waterfall chart walking gross income/)).toBeTruthy()
    expect(screen.getByLabelText(/Stacked bar chart of tax by jurisdiction per year/)).toBeTruthy()
    expect(screen.getByRole('group', { name: /Export tax-trend/ })).toBeTruthy()
  })

  it('renders the per-jurisdiction detail table straight from the summary payload', async () => {
    const detailed = summaryFor(2024)
    detailed.federal = {
      agi: '250000.00', taxable_income: '181305.00', tax: '40782.88', effective_rate: '0.163132',
    }
    detailed.medicare = {
      w2_income: '260000.00', taxable_wages: '250000.00', tax: '4325.00', effective_rate: '0.017300',
    }
    detailed.capital_gains = {
      taxable_income: '181305.00', gains_amount: '20000.00', tax: '3000.00', effective_rate: '0.150000',
    }
    detailed.niit = {
      taxable_income: '10000.00', gains_amount: '25000.00', tax: '380.00', effective_rate: '0.015200',
    }
    vi.mocked(fetchTaxSummary).mockResolvedValue(detailed)
    renderPage('/taxes?section=summary')

    await screen.findByText('By jurisdiction')
    // Every cell is the payload's own figure formatted — Base, Taxable, Tax, Eff. rate.
    const federal = jurisdictionTable().getByText('Federal').closest('tr')!
    expect(federal.textContent).toContain('$250,000.00')
    expect(federal.textContent).toContain('$181,305.00')
    expect(federal.textContent).toContain('$40,782.88')
    expect(federal.textContent).toContain('16.3%')
    // NIIT: Base is net investment income, Taxable the surcharged base.
    const niit = jurisdictionTable().getByText('NIIT').closest('tr')!
    expect(niit.textContent).toContain('$25,000.00')
    expect(niit.textContent).toContain('$10,000.00')
    expect(niit.textContent).toContain('$380.00')
    expect(niit.textContent).toContain('1.5%')
    // Capital gains: Base is the gains, Taxable the ordinary income they stack on.
    const cg = jurisdictionTable().getByText('Capital gains').closest('tr')!
    expect(cg.textContent).toContain('$20,000.00')
    expect(cg.textContent).toContain('$181,305.00')
  })

  it('renders the NIIT row as em-dashes against a pre-C payload', async () => {
    // A payload with NO niit key at all — what a stored summary from before workstream C
    // looks like. Built explicitly (delete, not "trust the fixture") so this pin survives
    // whatever Plan C did to the shared summaryFor. Absence is em-dash, never $0.00.
    const preC = { ...summaryFor(2024) }
    delete preC.niit
    vi.mocked(fetchTaxSummary).mockResolvedValue(preC)
    renderPage('/taxes?section=summary')
    await screen.findByText('By jurisdiction')
    const niit = jurisdictionTable().getByText('NIIT').closest('tr')!
    expect(niit.textContent?.match(/—/g)).toHaveLength(4)
    expect(niit.textContent).not.toContain('$0.00')
  })

  it('mounts the marginal card from the year’s own summary and tables', async () => {
    renderPage('/taxes?section=summary')
    // bracketsFor carries one federal bracket (10% at $0) and no state table, and the
    // fixture year's taxable income is 0: the sentence prices the bottom bracket while the
    // ladder itself is undrawable. The default beforeEach leaves the trend feed EMPTY, so
    // the page's only chart is the waterfall — the count must stay 1, proving the card
    // added no chart here.
    expect(await screen.findByText('Marginal rates — 2024')).toBeTruthy()
    expect(
      screen.getByText('Your next $1,000 of ordinary income costs $100.00 federal.'),
    ).toBeTruthy()
    await waitFor(() => expect(screen.getAllByTestId('echart')).toHaveLength(1))
  })

  it('renders every engine warning verbatim, including the sparse-year key line', async () => {
    const sparse = summaryFor(2024)
    sparse.warnings = [MISSING_KEYS_LINE, 'no state brackets for 2024: state tax computed as 0']
    vi.mocked(fetchTaxSummary).mockResolvedValue(sparse)
    renderPage('/taxes?section=summary')

    // One text node, wrapped by CSS — not truncated, not summarised, not re-worded.
    expect(await screen.findByText(MISSING_KEYS_LINE)).toBeTruthy()
    expect(screen.getByText('no state brackets for 2024: state tax computed as 0')).toBeTruthy()
  })

  it('lifts the missing-deduction warning out of the muted list', async () => {
    // 4e (2026-09-09): the deduction sentence says the figures above are overstated, which
    // is the one warning a reader must not skim past — so it is an alert in the advisory
    // register, while the key list stays the muted note it always was.
    const sparse = summaryFor(2024)
    sparse.warnings = [DEDUCTION_WARNING, MISSING_KEYS_LINE]
    vi.mocked(fetchTaxSummary).mockResolvedValue(sparse)
    renderPage('/taxes?section=summary')

    const alert = await screen.findByRole('alert')
    // The alert carries a door now (2026-12-07 filing-status spec §13); the engine's sentence is
    // still its first paragraph, verbatim.
    expect(alert.querySelector('p')?.textContent).toBe(DEDUCTION_WARNING)
    expect(within(alert).getByRole('button', { name: 'Set the standard deduction in Tax tables' })).toBeTruthy()
    expect(alert.className).toContain('is-alert')
    // Everything the engine said is still on screen, in the register it belongs to.
    const muted = screen.getByText(MISSING_KEYS_LINE)
    expect(muted.closest('.tax-warnings')?.className).not.toContain('is-alert')
  })

  it('offers a note instead of a waterfall for a year that computes to zeros', async () => {
    const zeros = summaryFor(2024)
    zeros.totals = {
      gross_income: '0.00', total_income: '0.00', total_tax: '0.00',
      take_home: '0.00', effective_rate: null,
    }
    vi.mocked(fetchTaxSummary).mockResolvedValue(zeros)
    renderPage('/taxes?section=summary')

    expect(await screen.findByText(/nothing to chart yet/i)).toBeTruthy()
    // And an empty feed is an answer of its own, distinct from "still loading".
    expect(await screen.findByText(/no years with stored inputs/i)).toBeTruthy()
    expect(screen.queryByTestId('echart')).toBeNull()
  })

  it('loads the trend feed once per visit, and again after a save lands', async () => {
    renderPage('/taxes?section=inputs')
    await readyInputs()
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    await waitFor(() => expect(vi.mocked(fetchAllTaxSummaries)).toHaveBeenCalledTimes(1))

    // A year switch cannot move an ALL-years feed, so it must not spend a request on it.
    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    await waitFor(() => expect(vi.mocked(fetchTaxSummary)).toHaveBeenCalledTimes(2))
    expect(vi.mocked(fetchAllTaxSummaries)).toHaveBeenCalledTimes(1)
    // The switch itself must LAND (not just be called) before the save below: this races
    // parallel-load scheduling under the full suite, so the assertion must retry — saving
    // against the still-mounted 2024 editor would echo year 2024, which onInputsSaved
    // drops as stale, and the trend refetch this test is about would never fire.
    await waitFor(() => expect(deleteYearButton().getAttribute('aria-disabled') === 'true').toBe(false))

    // A save does move it: this year's column just changed.
    fireEvent.change(salary(), { target: { value: '210000' } })
    fireEvent.click(saveInputs())
    await waitFor(() => expect(vi.mocked(fetchAllTaxSummaries)).toHaveBeenCalledTimes(2))
  })

  it('lets only the newest trend feed land', async () => {
    // The panel keeps a sequence of its own: the page's `summarySeqRef` guards the
    // per-year totals, and nothing there can speak for an ALL-years feed.
    const slow = deferred<TaxSummariesOut>()
    const fast = deferred<TaxSummariesOut>()
    vi.mocked(fetchAllTaxSummaries)
      .mockReturnValueOnce(slow.promise) // the mount feed
      .mockReturnValueOnce(fast.promise) // the one the save's refreshKey bump starts
    renderPage('/taxes?section=inputs')
    await readyInputs()
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    await waitFor(() => expect(vi.mocked(fetchAllTaxSummaries)).toHaveBeenCalledTimes(1))

    // A save bumps refreshKey while the mount feed is still open — two feeds in flight.
    fireEvent.change(salary(), { target: { value: '210000' } })
    fireEvent.click(saveInputs())
    await waitFor(() => expect(vi.mocked(fetchAllTaxSummaries)).toHaveBeenCalledTimes(2))

    await act(async () => {
      fast.resolve({ years: [summaryFor(2025), summaryFor(2026)] })
    })
    await waitFor(() => expect(trendCategories()).toBe('2025,2026'))

    // The mount feed answers LAST, carrying years the save has already superseded.
    await act(async () => {
      slow.resolve({ years: [summaryFor(2021), summaryFor(2022)] })
    })
    expect(trendCategories()).toBe('2025,2026')
  })

  it('pins a year beside the unchanged trend and clears it explicitly', async () => {
    // The shared fixture computes every jurisdiction to zero; give 2023 a federal tax so
    // its pie has something to draw. (Replace the object — summaryFor aliases federal
    // and state to ONE `income` literal, so writing through it would tax both.)
    const taxed2023 = summaryFor(2023)
    taxed2023.federal = { ...taxed2023.federal, tax: '1000.00' }
    vi.mocked(fetchAllTaxSummaries).mockResolvedValue({ years: [taxed2023, summaryFor(2024)] })
    renderPage('/taxes?section=summary')
    await waitFor(() => expect(trendCategories()).toBe('2023,2024'))

    // The mock forwards the first category: 2023.
    fireEvent.click(trendChart())
    expect(await screen.findByText('Tax breakdown — 2023')).toBeTruthy()
    // The historical canvas remains mounted while the year is pinned beside it.
    expect(trendCategories()).toBe('2023,2024')
    expect(screen.getByLabelText(/Donut chart of 2023.s tax by jurisdiction/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open 2023 return' }).getAttribute('href')).toBe('/taxes?section=summary&year=2023')
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear selection' })[0])
    expect(trendCategories()).toBe('2023,2024')
    expect(screen.queryByText('Tax breakdown — 2023')).toBeNull()
  })

  // Production renders the page under DetailPanelProvider (round 3, the Taxes lane review): there the
  // pinned year opens in the explain dialog — its figures, its return link and its breakdown — over the
  // trend, which stays mounted with the pin on its card, as the dock held them on main. Clear selection
  // in the dialog lets the year go and takes the dialog with it. The test above pins the inline path
  // (no provider). The card is found by its heading: the dialog's subtitle repeats its title.
  it('opens a pinned year in the explain dialog over the unchanged trend, under the provider', async () => {
    const taxed2023 = summaryFor(2023)
    taxed2023.federal = { ...taxed2023.federal, tax: '1000.00' }
    vi.mocked(fetchAllTaxSummaries).mockResolvedValue({ years: [taxed2023, summaryFor(2024)] })
    render(
      <MemoryRouter initialEntries={['/taxes?section=summary']}>
        <ConfirmProvider><DetailPanelProvider><TaxesPage /></DetailPanelProvider></ConfirmProvider>
        <LocationProbe />
      </MemoryRouter>,
    )
    const card = () => screen.getByRole('heading', { name: 'Tax composition by year' }).closest('.card') as HTMLElement
    const chart = () => within(card()).getAllByTestId('echart')[0]
    await waitFor(() => expect(chart().getAttribute('data-categories')).toBe('2023,2024'))

    fireEvent.click(chart()) // the mock forwards the first category: 2023
    const dialog = await screen.findByRole('dialog', { name: 'Tax year 2023' })
    expect(dialog.querySelector('.dialog-subtitle')?.textContent).toBe('Tax composition by year')
    expect(within(dialog).getByRole('article', { name: 'Tax year 2023 selected values' })).toBeTruthy()
    expect(within(dialog).getByText('Total tax')).toBeTruthy()
    expect(within(dialog).getByRole('link', { name: 'Open 2023 return' }).getAttribute('href')).toBe('/taxes?section=summary&year=2023')
    expect(within(dialog).getByText('Tax breakdown — 2023')).toBeTruthy()
    expect(within(dialog).getByLabelText(/Donut chart of 2023.s tax by jurisdiction/)).toBeTruthy()
    // The historical canvas stays mounted behind it, the year pinned on its card.
    expect(chart().getAttribute('data-categories')).toBe('2023,2024')
    expect(within(card()).queryByText(/^Pinned:/)).toBeNull()
    expect(screen.getByTestId('location').textContent).toContain('comp=2023')

    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear selection' }))
    await waitFor(() => expect(screen.getByTestId('location').textContent).not.toContain('comp='))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(within(card()).queryByText('Pinned: Tax year 2023')).toBeNull()
    expect(chart().getAttribute('data-categories')).toBe('2023,2024')
  })

  it('offers an explicit clear action when the selected year has no drawable tax', async () => {
    // Every jurisdiction is zero in the shared fixture: the drill-in opens on a year
    // with no drawable slice, and the button is the only chart-free way back.
    vi.mocked(fetchAllTaxSummaries).mockResolvedValue({ years: [summaryFor(2023)] })
    renderPage('/taxes?section=summary')
    await waitFor(() => expect(trendCategories()).toBe('2023'))

    fireEvent.click(trendChart())
    expect(await screen.findByText('Tax breakdown — 2023')).toBeTruthy()
    expect(screen.getByText('No tax computed for 2023.')).toBeTruthy()
    // The footer's totals line ends "— click the chart to go back", which is an
    // instruction to click something that is not drawn; the button is the way back and
    // the actions row already offers it.
    expect(screen.queryByText(/click the chart to go back/i)).toBeNull()

    fireEvent.click(screen.getAllByRole('button', { name: 'Clear selection' })[0])
    await waitFor(() => expect(trendCategories()).toBe('2023'))
    expect(screen.queryByText('No tax computed for 2023.')).toBeNull()
  })

  it('notes a trend-feed failure without disturbing the selected year', async () => {
    vi.mocked(fetchAllTaxSummaries).mockRejectedValue(new ApiError('trend unavailable', 503))
    renderPage('/taxes?section=summary')

    expect(await screen.findByText('trend unavailable')).toBeTruthy()
    // Different request, still on screen: the year's own totals are unaffected.
    expect(screen.getByText('$123,456.78')).toBeTruthy()
    expect(screen.getAllByTestId('echart')).toHaveLength(1)
  })

  // --- deleting a year (Task 4) ---------------------------------------------------------

  it('offers a delete affordance that is shut until a year is selected', async () => {
    // A fresh database has nothing to delete — and the button still has to be THERE, or
    // its disabled state would be indistinguishable from a missing feature.
    vi.mocked(fetchTaxYears).mockResolvedValue([])
    renderPage('/taxes?section=summary')
    await screen.findByText(/no tax years yet/i)

    // The exact label, pinned once: every other test here finds it by pattern. It lives in the
    // year menu's dialog now, so the helper opens that first.
    expect(deleteYearButton().getAttribute('aria-disabled') === 'true').toBe(true)
    expect(screen.getByRole('button', { name: 'Delete year…' })).toBeTruthy()
    // A shut door asks nothing and sends nothing.
    fireEvent.click(deleteYearButton())
    expect(screen.queryByText(/and all of its inputs and brackets/)).toBeNull()
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(vi.mocked(deleteTaxYear)).not.toHaveBeenCalled()
  })

  it('asks the delete’s one question from the year dialog and nothing else — Cancel leaves the typed work', async () => {
    renderPage('/taxes?section=inputs')
    await readyInputs()
    // Unsaved work, so the discard gate would fire too if the page stacked questions.
    fireEvent.change(salary(), { target: { value: '999' } })

    fireEvent.click(deleteYearButton())
    // The question is asked where the reader is looking (2026-09-13 polish spec §11), not in a
    // window.confirm — and it is the STRONGER one: deleting the year throws away the saved rows
    // as well as the typed ones, so "discard unsaved changes?" has nothing left to ask.
    expect(screen.getByText(DELETE_2024_CONFIRM)).toBeTruthy()
    expect(confirmSpy).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    // Declined: no request, the question is gone, and the typed work is still there.
    expect(vi.mocked(deleteTaxYear)).not.toHaveBeenCalled()
    expect(screen.queryByText(DELETE_2024_CONFIRM)).toBeNull()
    expect(salary().value).toBe('$999.00')
    // And no busy leaked out of a question answered "no" — the door is open for a second thought.
    expect(deleteYearButton().getAttribute('aria-disabled') === 'true').toBe(false)
  })

  it('deletes the selected year, then reloads the list and clears the detail panel', async () => {
    // Through the app's dialog layer, under browser focus rules (dialog surfaces, review decision
    // I7): the inert page takes no caret while the year dialog is up, so the landing below is real.
    const restoreFocus = installRealisticFocus()
    try {
      vi.mocked(fetchTaxYears)
        .mockResolvedValueOnce([year2023, year2024])
        .mockResolvedValueOnce([year2023])
      renderPage('/taxes?section=summary', { withDialogs: true })
      await readyInputs()
      await waitFor(() => expect(deleteYearButton().getAttribute('aria-disabled') === 'true').toBe(false))

      fireEvent.click(deleteYearButton())
      fireEvent.click(confirmDeleteButton())
      await waitFor(() => expect(vi.mocked(deleteTaxYear)).toHaveBeenCalledWith(2024))

      // The list is reloaded and the deleted year is gone from the chips...
      await waitFor(() => expect(vi.mocked(fetchTaxYears)).toHaveBeenCalledTimes(2))
      await waitFor(() => expect(screen.queryByRole('button', { name: '2024' })).toBeNull())
      expect(screen.getByRole('button', { name: '2023' })).toBeTruthy()
      // ...and nothing is selected, so the editors and the totals went with it rather than
      // sitting there as a year the server no longer has.
      expect(await screen.findByText(/select a tax year/i)).toBeTruthy()
      expect(screen.queryByLabelText('Annual Salary')).toBeNull()
      expect(screen.queryByText('$123,456.78')).toBeNull()
      // The delete has settled with its dialog closed and the caret on the door that opened it.
      expect(screen.queryByRole('dialog', { name: 'New tax year' })).toBeNull()
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New tax year…' }))
      // Nothing was refetched for the year that is gone.
      expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledTimes(1)
      expect(vi.mocked(fetchTaxSummary)).toHaveBeenCalledTimes(1)
      expect(screen.queryByRole('alert')).toBeNull()
      // With no year selected the delete door is shut (read by opening the dialog again, last,
      // since opening it moves the caret).
      expect(deleteYearButton().getAttribute('aria-disabled') === 'true').toBe(true)
    } finally {
      restoreFocus()
    }
  })

  it('drops an inputs save that echoes into the year being deleted', async () => {
    const save = deferred<TaxInputsOut>()
    const del = deferred<void>()
    vi.mocked(putTaxInputs).mockReturnValueOnce(save.promise)
    vi.mocked(deleteTaxYear).mockReturnValueOnce(del.promise)
    vi.mocked(fetchTaxYears)
      .mockResolvedValueOnce([year2023, year2024])
      .mockResolvedValue([year2023])
    renderPage('/taxes?section=inputs')
    await readyInputs()

    // A save against 2024 is still open when the year is deleted out from under it.
    fireEvent.change(salary(), { target: { value: '210000' } })
    fireEvent.click(saveInputs())
    await waitFor(() => expect(vi.mocked(putTaxInputs)).toHaveBeenCalledTimes(1))

    fireEvent.click(deleteYearButton())
    fireEvent.click(confirmDeleteButton())
    await waitFor(() => expect(vi.mocked(deleteTaxYear)).toHaveBeenCalledWith(2024))
    const summaries = vi.mocked(fetchTaxSummary).mock.calls.length
    const lists = vi.mocked(fetchTaxYears).mock.calls.length

    // The PUT answers MID-delete. The page stopped belonging to 2024 at click time, so this
    // echo is already stale: nothing may be spent on a year that is on its way out.
    await act(async () => {
      save.resolve(inputsFor(2024))
    })
    expect(vi.mocked(fetchTaxSummary)).toHaveBeenCalledTimes(summaries)
    expect(vi.mocked(fetchTaxYears)).toHaveBeenCalledTimes(lists)
    expect(screen.queryByRole('alert')).toBeNull()

    // The delete lands last: the chip goes, the page ends on the prompt, and the echo never
    // bought a totals refresh on the way there.
    await act(async () => {
      del.resolve(undefined)
    })
    expect(await screen.findByText(/select a tax year/i)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('button', { name: '2024' })).toBeNull())
    expect(vi.mocked(fetchTaxSummary)).toHaveBeenCalledTimes(summaries)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('surfaces a delete failure verbatim and keeps the year on screen', async () => {
    vi.mocked(deleteTaxYear).mockRejectedValue(new ApiError('tax year 2024 not found', 404))
    renderPage('/taxes?section=inputs')
    await readyInputs()

    fireEvent.click(deleteYearButton())
    fireEvent.click(confirmDeleteButton())
    expect(await screen.findByText('tax year 2024 not found')).toBeTruthy()
    // Nothing was dropped: the list was never reloaded and the year is still the page's.
    expect(vi.mocked(fetchTaxYears)).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: '2024' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: '2023' })).toBeTruthy()
    expect(salary().value).toBe('$200,000.00')
    // The door is open again for a second try.
    await waitFor(() => expect(deleteYearButton().getAttribute('aria-disabled') === 'true').toBe(false))
  })

  it('leaves the whatif family in the URL for the card to read, and re-keys it on a year switch', async () => {
    renderPage('/taxes?whatif=sale%3A7%3A40')
    await screen.findByTestId('whatif-panel')
    // Deliberately NOT read or cleared here: the entries are the PANEL's state now
    // (WhatIfPanel.test.tsx owns that grammar), and this page only re-keys the card by year.
    expect(screen.getByTestId('location').textContent).toBe('/taxes?whatif=sale%3A7%3A40')

    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2023))

    // waitFor, not a bare read off findByTestId: the card is on screen either way (it is the
    // PROPS that move), and the year only reaches it when the switch's three payloads land —
    // which the "was 2023 requested" wait above does not promise. Read straight, this raced
    // the Promise.all's own microtasks and read 2024 about one run in six.
    await waitFor(() =>
      expect(screen.getByTestId('whatif-panel').getAttribute('data-year')).toBe('2023'),
    )
    // The scenario belongs to the URL, not to the year: it survives the switch to be re-run
    // against whichever year is now on screen.
    expect(screen.getByTestId('location').textContent).toContain('whatif=sale%3A7%3A40')
  })

  // The SINGLE-column branch: annual_salary is a per-person key, but a one-person year has
  // exactly one row for it, so the household total and the primary's row are the same number
  // and the `values` shorthand writes what the scenario previewed.
  it('undoes the exact Apply batch, asking before replacing newer input edits', async () => {
    renderPage('/taxes?section=whatif')
    await screen.findByTestId('whatif-panel')
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 override to 2024' }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Applied 1 override to 2024', expect.objectContaining({ action: expect.any(Object) })))
    expect(putTaxInputsLogged).toHaveBeenCalledWith(2024, { values: { annual_salary: '210000' } })
    const undo = toast.success.mock.calls.find(call => call[0] === 'Applied 1 override to 2024')![1].action.onAction as () => Promise<boolean>
    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    fireEvent.change(salary(), { target: { value: '222222' } })
    confirmSpy.mockReturnValue(false)
    await act(async () => { expect(await undo()).toBe(false) })
    expect(undoBatch).not.toHaveBeenCalled()
    expect(salary().value).toBe('$222,222.00')
    confirmSpy.mockReturnValue(true)
    await act(async () => { expect(await undo()).toBe(true) })
    expect(undoBatch).toHaveBeenCalledExactlyOnceWith('inputs-batch')
    expect(salary().value).toBe('$200,000.00')
  })

  it('offers no Undo when Apply reports a null batch', async () => {
    vi.mocked(putTaxInputsLogged).mockResolvedValue({ data: inputsFor(2024), batchId: null })
    renderPage('/taxes?section=whatif')
    await screen.findByTestId('whatif-panel')
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 override to 2024' }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Applied 1 override to 2024', undefined))
  })

  it('Undo for a different year preserves the active year and its newer draft', async () => {
    renderPage('/taxes?section=whatif')
    await screen.findByTestId('whatif-panel')
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 override to 2024' }))
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    const undo = toast.success.mock.calls.find(call => call[0] === 'Applied 1 override to 2024')![1].action.onAction as () => Promise<boolean>
    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    await waitFor(() => expect(screen.getByTestId('whatif-panel').getAttribute('data-year')).toBe('2023'))
    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    fireEvent.change(salary(), { target: { value: '333333' } })
    confirmSpy.mockClear()
    await act(async () => { await undo() })
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(fetchTaxInputs).toHaveBeenLastCalledWith(2024)
    expect(salary().value).toBe('$333,333.00')
    expect(screen.getByRole('button', { name: '2023' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('a refused Apply Undo leaves the current inputs untouched for the toast to report', async () => {
    renderPage('/taxes?section=whatif')
    await screen.findByTestId('whatif-panel')
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 override to 2024' }))
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    const undo = toast.success.mock.calls.find(call => call[0] === 'Applied 1 override to 2024')![1].action.onAction as () => Promise<boolean>
    vi.mocked(undoBatch).mockRejectedValue(new ApiError('A later edit superseded this change', 409))
    const reads = vi.mocked(fetchTaxInputs).mock.calls.length
    // The real toast will consume its action on refusal. Even that path gives focus to
    // the surviving year control before the action disappears.
    const action = document.createElement('button')
    document.body.append(action)
    action.focus()
    await expect(undo()).rejects.toThrow('A later edit superseded this change')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '2024' })))
    action.remove()
    expect(fetchTaxInputs).toHaveBeenCalledTimes(reads)
  })

  it('Apply from the what-if confirms before → after, PUTs the overrides once and remounts the inputs form', async () => {
    // The PUT echo carries the moved salary — the remount is what puts it on screen,
    // because InputsForm ignores prop replacement by design.
    const echo = inputsFor(2024)
    echo.sections[0].items[0].value = '210000.0000'
    vi.mocked(putTaxInputs).mockResolvedValue(echo)
    renderPage('/taxes?section=inputs')
    await readyInputs()
    fireEvent.click(screen.getByRole('tab', { name: 'What-if' }))
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 override to 2024' }))
    expect(confirmSpy).toHaveBeenCalledTimes(1)
    // The server's own before → after, and only for the key actually being WRITTEN.
    expect(confirmSpy.mock.calls[0][0]).toBe(
      "This writes 1 input to 2024's stored return and reloads the Inputs view. Continue?\nAnnual Salary: $188,930.00 → $210,000.00",
    )
    await waitFor(() => expect(vi.mocked(putTaxInputs)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(putTaxInputs)).toHaveBeenCalledWith(2024, {
      values: { annual_salary: '210000' },
    })
    // The same landing chain the withholding card's Apply uses: remounted form, fresh totals.
    await waitFor(() => expect(salary().value).toBe('$210,000.00'))
    await waitFor(() => expect(vi.mocked(fetchTaxSummary)).toHaveBeenCalledTimes(2))
  })

  it('the Apply confirmation speaks each input’s unit: a percent as a percent, a count whole (2026-09-23 spec §W10)', async () => {
    whatIfApply.overrides = { unq_div_state_exempt_pct: '0.95', pay_periods: '20' }
    whatIfApply.changed = [
      {
        key: 'unq_div_state_exempt_pct',
        label: 'Treasury-fund dividends — state-exempt share (%)',
        before: '0.9753',
        after: '0.9500',
        unit: 'percent',
      },
      { key: 'pay_periods', label: 'Pay periods', before: '24', after: '20', unit: 'count' },
    ]
    renderPage('/taxes?section=whatif')
    await screen.findByTestId('whatif-panel')
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 override to 2024' }))
    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(confirmSpy.mock.calls[0][0]).toBe(
      "This writes 2 inputs to 2024's stored return and reloads the Inputs view. Continue?\n" +
        'Treasury-fund dividends — state-exempt share (%): 97.53% → 95%\n' +
        'Pay periods: 24 → 20',
    )
  })

  it('names the unsaved edits Apply is about to discard', async () => {
    renderPage('/taxes?section=inputs')
    await readyInputs()
    fireEvent.change(salary(), { target: { value: '$999,000' } })
    fireEvent.click(screen.getByRole('tab', { name: 'What-if' }))
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 override to 2024' }))
    // ONE question, not two: the write and the discard are the same decision.
    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(confirmSpy.mock.calls[0][0]).toContain(
      "reloads the Inputs view, discarding its unsaved edits. Continue?",
    )
    // The epoch remount threw the typed value away with the form that held it.
    await waitFor(() => expect(salary().value).toBe('$200,000.00'))
  })

  it('a declined confirm writes nothing', async () => {
    confirmSpy.mockReturnValue(false)
    renderPage('/taxes?section=whatif')
    await screen.findByTestId('whatif-panel')
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 override to 2024' }))
    expect(vi.mocked(putTaxInputs)).not.toHaveBeenCalled()
  })

  it('refuses Apply for a per-person key on a multi-column year, naming the form that can split it', async () => {
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
    renderPage('/taxes?section=whatif')
    await screen.findByTestId('whatif-panel')
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 override to 2024' }))

    // The engine reads ONE household figure, so the what-if applied 210000 to Alex + Sam's
    // total — but this PUT's `values` shorthand writes the PRIMARY's row alone, leaving Sam's
    // 90000 standing: 300000 stored under a 210000 answer. Refused before the confirm, so the
    // user is never asked to approve a write that cannot mean what it says.
    expect(vi.mocked(putTaxInputs)).not.toHaveBeenCalled()
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(
      await screen.findByText(
        'Annual Salary is stored per person, and 2024 is filed with 2 columns — the scenario ran against their total. Edit it in Tax inputs — 2024, which says which person.',
      ),
    ).toBeTruthy()
  })

  it('hands the year’s input definitions to the what-if card, deduped by key', async () => {
    // A married payload repeats annual_salary once per person column; the override list
    // must carry the KEY once — overrides are household-level.
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
    renderPage('/taxes?section=whatif')
    const panel = await screen.findByTestId('whatif-panel')
    await waitFor(() => expect(panel.getAttribute('data-defs')).toBe('annual_salary'))
  })

  it('keeps computed keys out of the what-if override list', async () => {
    // A derived total is computed from its components (2026-09-11 spec §1.4) and the PUT
    // 422s a write to one, so offering it here would be a menu entry whose only possible
    // outcome is a server sentence. Override the components instead.
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => {
      const inputs = inputsFor(year)
      inputs.sections[0].items.push({
        key: 'gross_paycheck', label: 'Gross Paycheck', sort_order: 20,
        is_derived: true, value: '8333.3333', suggested: null,
        unit: 'money', suggestion_source: null, formula: 'Annual Salary ÷ 24',
        is_per_person: true, person_id: 1,
      })
      return inputs
    })
    renderPage('/taxes?section=whatif')
    const panel = await screen.findByTestId('whatif-panel')
    await waitFor(() => expect(panel.getAttribute('data-defs')).toBe('annual_salary'))
  })

  // --- the withholding card (Task 9) ----------------------------------------------------
  // Clock-relative years throughout, never a pinned 2026: the card is the CURRENT year's or
  // nothing at all, and a hard-coded fixture year would rot on a New Year's Day.

  const yearRow = (year: number): TaxYearOut => ({
    year, notes: null, input_count: 21, bracket_count: 42, filing_status: 'single',
  })

  it('mounts the will-I-owe card on the current year and loads it for that year', async () => {
    const thisYear = new Date().getFullYear()
    vi.mocked(fetchTaxYears).mockResolvedValue([yearRow(thisYear - 1), yearRow(thisYear)])
    renderPage('/taxes?section=summary')

    // The latest year wins on arrival, and it is this one.
    expect(await screen.findByText(`Will I owe? — ${thisYear}`)).toBeTruthy()
    await waitFor(() => expect(vi.mocked(fetchWithholding)).toHaveBeenCalledWith(thisYear))
    // The card's own figures, from its own feed — not the summary panel's. Since the 2026-12-16
    // secondary tabs spec §1 the tax figure sits in the answer's sum line and its legend, twice.
    expect((await screen.findAllByText('$5,000.00')).length).toBeGreaterThan(0)
    expect(screen.getByRole('figure', { name: 'Projected tax against projected withholding' })).toBeTruthy()
  })

  it('leaves the card off a past year rather than spending a request on the 422', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([yearRow(new Date().getFullYear() - 1)])
    renderPage('/taxes?section=summary')
    await readyInputs()

    // The endpoint refuses any year but the current one; the page asks the same question here
    // rather than drawing a card whose only possible content is that refusal.
    expect(screen.queryByText(/will i owe/i)).toBeNull()
    expect(vi.mocked(fetchWithholding)).not.toHaveBeenCalled()
  })

  it('takes the card away when the user switches off the current year', async () => {
    const thisYear = new Date().getFullYear()
    vi.mocked(fetchTaxYears).mockResolvedValue([yearRow(thisYear - 1), yearRow(thisYear)])
    renderPage('/taxes?section=summary')
    await screen.findByText(`Will I owe? — ${thisYear}`)

    fireEvent.click(screen.getByRole('button', { name: String(thisYear - 1) }))
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(thisYear - 1))
    // Gone with the year it belonged to, and no second request was spent on the way out.
    await waitFor(() => expect(screen.queryByText(/will i owe/i)).toBeNull())
    expect(vi.mocked(fetchWithholding)).toHaveBeenCalledTimes(1)
  })

  // Found on the real-data walk (2026-09-24): the card is mounted once and kept mounted while
  // the other views are open, so it went on showing the answer from BEFORE a save or a status
  // change — the reconciliation strip's "Your inputs" column still reading a line the user had
  // just fixed in Inputs, and a year changed to MFS (no tables) still showing MFJ's figures under
  // a dialog that had just said Will I owe? would be unavailable.
  it('reloads the card when the year’s inputs are saved in the form', async () => {
    const thisYear = new Date().getFullYear()
    vi.mocked(fetchTaxYears).mockResolvedValue([yearRow(thisYear)])
    renderPage('/taxes?section=summary')
    await screen.findByText(`Will I owe? — ${thisYear}`)
    await waitFor(() => expect(vi.mocked(fetchWithholding)).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    fireEvent.change(await screen.findByLabelText('Annual Salary'), { target: { value: '$210,000' } })
    fireEvent.click(screen.getByRole('button', { name: /save inputs/i }))
    await waitFor(() => expect(vi.mocked(putTaxInputs)).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(vi.mocked(fetchWithholding)).toHaveBeenCalledTimes(2))
  })

  it('reloads the card when the year’s status changes, and again when the change is undone', async () => {
    const thisYear = new Date().getFullYear()
    vi.mocked(fetchTaxYears).mockResolvedValue([yearRow(thisYear)])
    renderPage('/taxes?section=summary', { withDialogs: true })
    await screen.findByText(`Will I owe? — ${thisYear}`)
    await waitFor(() => expect(vi.mocked(fetchWithholding)).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
    const dialog = screen.getByRole('dialog', { name: `Filing status for ${thisYear}` })
    fireEvent.click(within(dialog).getByRole('radio', { name: /^Married filing separately/ }))
    const confirm = () =>
      within(dialog).getByRole('button', { name: 'Change to Married filing separately' }) as HTMLButtonElement
    await waitFor(() => expect(confirm().getAttribute('aria-disabled') === 'true').toBe(false))
    fireEvent.click(confirm())
    await waitFor(() => expect(vi.mocked(patchTaxYear)).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(vi.mocked(fetchWithholding)).toHaveBeenCalledTimes(2))

    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    const options = toast.success.mock.calls[0][1] as { action: { onAction: () => void } }
    options.action.onAction()
    await waitFor(() => expect(vi.mocked(undoBatch)).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(vi.mocked(fetchWithholding)).toHaveBeenCalledTimes(3))
  })

  it('vest Apply writes through the page: PUT, remounted form, fresh totals', async () => {
    const thisYear = new Date().getFullYear()
    vi.mocked(fetchTaxYears).mockResolvedValue([yearRow(thisYear)])
    // The one Apply is the RSU row's, in the reconciliation strip (2026-09-23 spec §W4).
    vi.mocked(fetchWithholding).mockImplementation(async (year: number) => ({
      ...withholdingFor(year),
      vest: {
        ...withholdingFor(year).vest,
        income_ytd: '31500.00',
        income_projected: '48000.00',
      },
      reconciliation: {
        rows: [
          {
            key: 'rsu', person_id: 1, person_name: 'Alex', label: 'RSU income', source: 'comp',
            typed: '0.00', typed_keys: ['w2_stock_rsus_sold'], projected: '48000.00',
            difference: '48000.00', tax_effect: '16000.00', flagged: true,
            facts: {
              typed_pay_periods: null, typed_checkpoint: null, projected_checks: null,
              projected_from: null, capped_at: null, future_vest_income: '16500.00',
              quote_tolerance: '1650.00', reference_price: '100.0000', reference_date: null,
            },
            apply: { key: 'w2_stock_rsus_sold', person_id: 1, value: '48000.00' },
          },
        ],
        flagged_count: 1,
        liability_if_matched: '21000.00',
        balance_if_matched: '17000.00',
        flag_above: '250.00',
        notes: [],
      },
    }))
    // The PUT echo carries a moved salary too — the remount is what puts it on screen,
    // because InputsForm ignores prop replacement by design.
    const echo = inputsFor(thisYear)
    echo.sections[0].items[0].value = '333000.0000'
    vi.mocked(putTaxInputs).mockResolvedValue(echo)
    renderPage('/taxes?section=summary')
    await screen.findByText(`Will I owe? — ${thisYear}`)

    fireEvent.click(
      await screen.findByRole('button', { name: 'Apply vest income to W-2 inputs' }),
    )
    await waitFor(() =>
      expect(vi.mocked(putTaxInputs)).toHaveBeenCalledWith(thisYear, {
        values: {},
        rows: [{ key: 'w2_stock_rsus_sold', person_id: 1, value: '48000.00' }],
      }),
    )
    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    // Remounted from the echo (a blurred AmountInput reads its formatted echo).
    await waitFor(() => expect(salary().value).toBe('$333,000.00'))
    // The page's save chain ran: totals refetched, and this card reloaded its own feed.
    await waitFor(() => expect(vi.mocked(fetchTaxSummary)).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(vi.mocked(fetchWithholding)).toHaveBeenCalledTimes(2))
  })
})

// The page's selected tax year lives in ?year= (2026-09-03 sandbox lane T): every card on
// this page — the what-if most of all — answers for ONE year, so a shared address has to
// name it. The assistant's "Open in what-if" link emits /taxes?whatif=…&year=YYYY.
describe('?year= selected tax year', () => {
  it('opens the year the URL names, and never loads the latest one on the way', async () => {
    renderPage('/taxes?year=2023&whatif=sale%3A7%3A40')
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2023))
    // The load-bearing half: 2023 is selected BEFORE anything is fetched, so the what-if
    // entries are never run against a year the link did not ask for — and the latest year's
    // three payloads are not spent on the way past it either.
    expect(vi.mocked(fetchTaxInputs)).not.toHaveBeenCalledWith(2024)
    await waitFor(() =>
      expect(screen.getByTestId('whatif-panel').getAttribute('data-year')).toBe('2023'),
    )
    // Read, not rewritten: the address the user is sitting on already says this.
    expect(screen.getByTestId('location').textContent).toBe(
      '/taxes?year=2023&whatif=sale%3A7%3A40',
    )
  })

  it('falls back to the latest year when the param is absent, garbled or unknown', async () => {
    renderPage('/taxes')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '2024' }).getAttribute('aria-pressed')).toBe('true'),
    )
    // A bare /taxes is left bare: this page writes the param from its own doors only, so it
    // never races the what-if card for the search string on arrival.
    expect(screen.getByTestId('location').textContent).toBe('/taxes')
    // Nothing was asked for, so nothing is said about it.
    expect(screen.queryByText(/has no tax year/)).toBeNull()
    cleanup()

    renderPage('/taxes?year=banana')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '2024' }).getAttribute('aria-pressed')).toBe('true'),
    )
    cleanup()

    // A year the list does not carry: the latest, the way a bare /taxes goes — and said, since
    // the link asked for another. A past year is not "yet" to come.
    renderPage('/taxes?year=1999')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '2024' }).getAttribute('aria-pressed')).toBe('true'),
    )
    expect(vi.mocked(fetchTaxInputs)).not.toHaveBeenCalledWith(1999)
    expect(screen.getByText('1999 has no tax year — showing 2024.').getAttribute('role')).toBe('status')
  })

  // Next year's tables are typed in months before that year has an input. A bare /taxes
  // opens the newest year that HAS inputs (defaultTaxYear), not a return of zeros.
  it('a bare /taxes opens the newest year with inputs, not a newer year that has only tables', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([year2023, year2024, year2025])
    renderPage('/taxes')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '2024' }).getAttribute('aria-pressed')).toBe('true'),
    )
    expect(screen.getByRole('button', { name: '2025' }).getAttribute('aria-pressed')).toBe('false')
    expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2024)
    // The empty year's three payloads are not spent on the way past it.
    expect(vi.mocked(fetchTaxInputs)).not.toHaveBeenCalledWith(2025)
    // Nothing was asked for, so nothing is said, and the address stays bare.
    expect(screen.queryByText(/has no tax year/)).toBeNull()
    expect(screen.getByTestId('location').textContent).toBe('/taxes')
    // The new-year box still counts from the NEWEST year: 2025 exists, so it offers 2026.
    expect(newYearInput().value).toBe('2026')
  })

  it('a link that names the empty year still opens it', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([year2023, year2024, year2025])
    renderPage('/taxes?year=2025')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '2025' }).getAttribute('aria-pressed')).toBe('true'),
    )
    expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2025)
    expect(vi.mocked(fetchTaxInputs)).not.toHaveBeenCalledWith(2024)
  })

  it('opens the newest year when no year has inputs yet', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([
      { ...year2023, input_count: 0 }, { ...year2024, input_count: 0 },
    ])
    renderPage('/taxes')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '2024' }).getAttribute('aria-pressed')).toBe('true'),
    )
  })

  it('says so when a link names a year not made yet — the comp follow-ups’ — until the user picks one', async () => {
    renderPage('/taxes?section=inputs&year=2025')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '2024' }).getAttribute('aria-pressed')).toBe('true'),
    )
    expect(screen.getByText('2025 has no tax year yet — showing 2024. Add it with New tax year… above.')).toBeTruthy()
    // Left in the URL, as every unknown year is: the page writes the param from its own doors.
    expect(screen.getByTestId('location').textContent).toBe('/taxes?section=inputs&year=2025')

    // A chip the user picks moves the page on; the notice was about the arrival only.
    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2023))
    expect(screen.queryByText(/has no tax year/)).toBeNull()
  })

  it('mirrors a chip pick into the URL, replace-style, beside the sibling params', async () => {
    renderPage('/taxes?whatif=sale%3A7%3A40')
    await screen.findByTestId('whatif-panel')

    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe(
        '/taxes?whatif=sale%3A7%3A40&year=2023',
      ),
    )
    // The what-if entries are untouched: two writers, one search string, and this one only
    // ever sets its own key.
    expect(navType()).toBe('REPLACE')
  })

  it('follows an in-page navigate to another year — the assistant link while /taxes is up', async () => {
    renderPage('/taxes?year=2023')
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2023))

    fireEvent.click(screen.getByRole('link', { name: 'go 2024' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '2024' }).getAttribute('aria-pressed')).toBe('true'),
    )
    expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2024)
  })

  it('drops the param with the year a delete removed', async () => {
    renderPage('/taxes?year=2024')
    await waitFor(() => expect(deleteYearButton().getAttribute('aria-disabled') === 'true').toBe(false))
    fireEvent.click(deleteYearButton())
    fireEvent.click(confirmDeleteButton())
    await waitFor(() => expect(vi.mocked(deleteTaxYear)).toHaveBeenCalledWith(2024))
    // Nothing is selected any more, so the URL must stop naming a year that is gone.
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/taxes'))
  })
})

// The composition card's drill is ?comp=, NOT ?year= — that one is the page's own selected
// tax year (below). Two different questions: this card's resting state is "no drill at all",
// which a selected year cannot say.
describe('?comp= composition drill (2026-08-25 spec §2d)', () => {
  it('opens the year pie straight from the URL', async () => {
    const taxed2023 = summaryFor(2023)
    taxed2023.federal = { ...taxed2023.federal, tax: '1000.00' }
    vi.mocked(fetchAllTaxSummaries).mockResolvedValue({ years: [taxed2023, summaryFor(2024)] })
    renderPage('/taxes?comp=2023')
    expect(await screen.findByText('Tax breakdown — 2023')).toBeTruthy()
  })

  it('drills independently of the year the PAGE is on', async () => {
    const taxed2023 = summaryFor(2023)
    taxed2023.federal = { ...taxed2023.federal, tax: '1000.00' }
    vi.mocked(fetchAllTaxSummaries).mockResolvedValue({ years: [taxed2023, summaryFor(2024)] })
    renderPage('/taxes?comp=2023')
    // The pie is 2023's while the page — and the what-if card it hands the year to — is
    // still on the latest year. One param each, so neither can drag the other.
    expect(await screen.findByText('Tax breakdown — 2023')).toBeTruthy()
    expect(screen.getByRole('button', { name: '2024' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('names a drilled year still in progress as an estimate (2026-09-23 spec §C7)', async () => {
    // Only the clock is faked: the feeds' promises and the findBy polling keep real timers.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2024, 5, 15)) // mid-June 2024: 2024 has not ended, 2023 has
    try {
      const taxed2023 = summaryFor(2023)
      taxed2023.federal = { ...taxed2023.federal, tax: '1000.00' }
      const taxed2024 = summaryFor(2024)
      taxed2024.federal = { ...taxed2024.federal, tax: '2000.00' }
      vi.mocked(fetchAllTaxSummaries).mockResolvedValue({ years: [taxed2023, taxed2024] })
      renderPage('/taxes?comp=2024')
      expect(await screen.findByText('Tax breakdown — 2024 (est.)')).toBeTruthy()
      cleanup()
      renderPage('/taxes?comp=2023')
      expect(await screen.findByText('Tax breakdown — 2023')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  // Review round 3 (2026-12-09 dialog surfaces): the drilled year's explain notes what the trend's
  // tooltip head says of it, in its words — the table's Status cell — and nothing once it has ended.
  it('notes a drilled year still in progress as the estimate its tooltip head names', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2024, 5, 15)) // mid-June 2024: 2024 has not ended, 2023 has
    const notesOf = (label: string) =>
      [...screen.getByRole('article', { name: `${label} selected values` }).querySelectorAll('.explain-notes li')].map(
        (note) => note.textContent,
      )
    try {
      vi.mocked(fetchAllTaxSummaries).mockResolvedValue({ years: [summaryFor(2023), summaryFor(2024)] })
      renderPage('/taxes?comp=2024')
      await screen.findByRole('article', { name: 'Tax year 2024 selected values' })
      expect(notesOf('Tax year 2024')).toEqual(['Estimate (in progress)'])
      cleanup()
      renderPage('/taxes?comp=2023')
      await screen.findByRole('article', { name: 'Tax year 2023 selected values' })
      expect(notesOf('Tax year 2023')).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  // Review round 1: the hint's estimate sentence and the table's mark exist only while a charted
  // year is still in progress — never as boilerplate on a book of finished years.
  it('says a year is an estimate — in the hint and the table — only while one is charted', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2024, 5, 15)) // mid-June 2024
    const hint = () => {
      fireEvent.click(screen.getByRole('button', { name: /^About Tax composition per year/ }))
      const text = screen.getByRole('tooltip').textContent ?? ''
      fireEvent.keyDown(window, { key: 'Escape' })
      return text
    }
    const card = () => screen.getByText('Tax composition by year').closest('section') as HTMLElement
    try {
      vi.mocked(fetchAllTaxSummaries).mockResolvedValue({ years: [summaryFor(2023), summaryFor(2024)] })
      renderPage()
      await waitFor(() => expect(trendCategories()).toBe('2023,2024'))
      expect(hint()).toContain('The current year is still in progress')
      fireEvent.click(within(card()).getByRole('button', { name: /table/i }))
      const table = within(card()).getByRole('table')
      expect(within(table).getByRole('columnheader', { name: 'Status' })).toBeTruthy()
      expect(within(table).getByText('Estimate (in progress)')).toBeTruthy()
      cleanup()
      vi.mocked(fetchAllTaxSummaries).mockResolvedValue({ years: [summaryFor(2022), summaryFor(2023)] })
      renderPage()
      await waitFor(() => expect(trendCategories()).toBe('2022,2023'))
      expect(hint()).not.toContain('in progress')
      fireEvent.click(within(card()).getByRole('button', { name: /table/i }))
      expect(within(card()).queryByText('Estimate (in progress)')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores a garbled or unknown year — the trend renders as usual', async () => {
    vi.mocked(fetchAllTaxSummaries).mockResolvedValue({
      years: [summaryFor(2023), summaryFor(2024)],
    })
    renderPage('/taxes?comp=banana')
    await waitFor(() => expect(trendCategories()).toBe('2023,2024'))
    expect(screen.queryByText(/Tax breakdown —/)).toBeNull()
    cleanup()
    renderPage('/taxes?comp=1999')
    await waitFor(() => expect(trendCategories()).toBe('2023,2024'))
    expect(screen.queryByText(/Tax breakdown —/)).toBeNull()
  })

  it('mirrors a trend-click drill into the URL, preserving sibling params, and clears it', async () => {
    const taxed2023 = summaryFor(2023)
    taxed2023.federal = { ...taxed2023.federal, tax: '1000.00' }
    vi.mocked(fetchAllTaxSummaries).mockResolvedValue({ years: [taxed2023, summaryFor(2024)] })
    renderPage('/taxes?whatif=sale%3A7%3A40&section=summary')
    await waitFor(() => expect(trendCategories()).toBe('2023,2024'))
    fireEvent.click(trendChart()) // the trend; the mock clicks 2023
    await screen.findByText('Tax breakdown — 2023')
    expect(screen.getByTestId('location').textContent).toBe(
      '/taxes?whatif=sale%3A7%3A40&section=summary&comp=2023',
    )
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear selection' })[0])
    await waitFor(() => expect(trendCategories()).toBe('2023,2024'))
    expect(screen.getByTestId('location').textContent).toBe('/taxes?whatif=sale%3A7%3A40&section=summary')
  })
})

describe('filing status (2026-08-26 design §6; a deliberate, undoable setting since 2026-09-23 spec §W8)', () => {
  // The scope row's status is TEXT with a Change… door; the dialog is the only way to move it.
  const statusText = () => document.querySelector('.filing-status-menu')?.textContent
  const statusDialog = () => screen.getByRole('dialog', { name: /^Filing status for / })
  const openStatus = () => fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
  const changeTo = (label: string) =>
    within(statusDialog()).getByRole('button', { name: `Change to ${label}` }) as HTMLButtonElement
  // Open, pick, wait for the server's rules to land (the confirm is shut while they load), press.
  async function chooseStatus(label: string) {
    openStatus()
    fireEvent.click(within(statusDialog()).getByRole('radio', { name: new RegExp(`^${label}`) }))
    await waitFor(() => expect(changeTo(label).getAttribute('aria-disabled') === 'true').toBe(false))
    fireEvent.click(changeTo(label))
  }

  // Since 2026-12-07 (filing-status spec §13) the caveat names whose separate return the Summary
  // shows — the payload's primary, Alex here — and says the Filing status view compares both.
  const CA_CAVEAT =
    'California is a community-property state; a true separate return splits community income 50/50 ' +
    '(Form 8958), which this calculator does not model. Summary shows Alex’s separate return; ' +
    'Filing status compares both returns.'

  it('reads the selected year’s status as text with a Change… door, never a one-click toggle', async () => {
    renderPage('/taxes?section=summary')
    await readyInputs()

    expect(statusText()).toBe('Filing status: Single · Change…')
    expect(screen.queryByRole('group', { name: 'Filing status' })).toBeNull()
    // The caveat belongs to MFS alone — a single year must not carry a warning about a
    // filing status it is not filed under.
    expect(screen.queryByText(CA_CAVEAT)).toBeNull()
  })

  it('keeps the control off a page with no year selected', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([])
    renderPage('/taxes?section=summary')
    await screen.findByText(/no tax years yet/i)
    expect(screen.queryByRole('button', { name: 'Change…' })).toBeNull()
  })

  it('names what a status would mean from the server’s rules, and sends nothing until confirmed', async () => {
    renderPage('/taxes?section=summary', { withDialogs: true })
    await readyInputs()
    openStatus()
    expect(vi.mocked(fetchStatusOptions)).toHaveBeenCalledWith(2024)
    fireEvent.click(within(statusDialog()).getByRole('radio', { name: /^Married filing separately/ }))
    await waitFor(() => expect(changeTo('Married filing separately').getAttribute('aria-disabled') === 'true').toBe(false))
    expect(
      Array.from(statusDialog().querySelectorAll('.filing-status-consequences li')).map(
        (li) => li.textContent,
      ),
    ).toEqual([
      'Alex’s inputs count on the return.',
      '2024 has no Married-filing-separately tables yet — the estimate, What-if and Will I owe? stay unavailable until you add or clone them in Tax tables.',
      // No withholding line: the Will I owe? card answers for the current year, not 2024.
      '2025’s prior-year safe harbor uses this year’s total tax.',
    ])
    expect(vi.mocked(patchTaxYear)).not.toHaveBeenCalled()
    expect(confirmSpy).not.toHaveBeenCalled()
  })

  it('PATCHes the new status and reloads the year under it', async () => {
    renderPage('/taxes?section=inputs', { withDialogs: true })
    await readyInputs()
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledTimes(1))

    await chooseStatus('Married filing jointly')

    await waitFor(() =>
      expect(vi.mocked(patchTaxYear)).toHaveBeenCalledWith(2024, {
        filing_status: 'married_joint',
      }),
    )
    // All THREE payloads move with the status — brackets are stored per (jurisdiction,
    // status), the inputs grow a person column, the summary is computed against the
    // status-selected tables — and the year is the one already on screen, so this only
    // happens because `selection` is replaced by a FRESH object.
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledTimes(2))
    expect(vi.mocked(fetchTaxInputs)).toHaveBeenLastCalledWith(2024)
    expect(vi.mocked(fetchTaxSummary)).toHaveBeenCalledTimes(2)
    // ...and the brackets GET names the NEW status, or it would read single's tables under
    // a married year.
    expect(vi.mocked(fetchTaxBrackets)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetchTaxBrackets)).toHaveBeenLastCalledWith(2024, 'married_joint')
    // The echo replaced the row, so the text follows without a list reload.
    await waitFor(() => expect(statusText()).toBe('Filing status: Married filing jointly · Change…'))
  })

  it('lands the caret on Change… once a status change has closed its dialog, with the year reloading behind it', async () => {
    // Browser focus rules (dialog surfaces, review decision I7): the inert page takes no caret
    // while the dialog is up, so Change… can only take it once the dialog has gone.
    const restoreFocus = installRealisticFocus()
    try {
      renderPage('/taxes?section=inputs', { withDialogs: true })
      await readyInputs()
      await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledTimes(1))
      const trigger = screen.getByRole('button', { name: 'Change…' })
      openStatus()
      expect(trigger.closest('[inert]')).not.toBeNull()
      // The caret opens on the year's own status: 2024 is filed single here.
      expect(document.activeElement).toBe(within(statusDialog()).getByRole('radio', { name: /^Single/ }))
      fireEvent.click(within(statusDialog()).getByRole('radio', { name: /^Married filing jointly/ }))
      await waitFor(() => expect(changeTo('Married filing jointly').getAttribute('aria-disabled') === 'true').toBe(false))
      fireEvent.click(changeTo('Married filing jointly'))

      await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Filing status for / })).toBeNull())
      expect(trigger.closest('[inert]')).toBeNull()
      expect(document.activeElement).toBe(trigger)
      // …and it stays there while the year reloads under its new status.
      await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledTimes(2))
      await waitFor(() => expect(statusText()).toBe('Filing status: Married filing jointly · Change…'))
      expect(document.activeElement).toBe(trigger)
    } finally {
      restoreFocus()
    }
  })

  it('offers the standard Undo, which restores the status and reloads the year under it', async () => {
    renderPage('/taxes?section=summary', { withDialogs: true })
    await readyInputs()
    await chooseStatus('Married filing separately')
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    const [message, options] = toast.success.mock.calls[0] as [
      string,
      { action: { label: string; onAction: () => void } },
    ]
    // The change log's own label (the PATCH records a batch and returns it in X-Change-Batch).
    expect(message).toBe('Changed 2024 filing status to Married filing separately')
    expect(options.action.label).toBe('Undo')
    await waitFor(() =>
      expect(vi.mocked(fetchTaxBrackets)).toHaveBeenLastCalledWith(2024, 'married_separate'),
    )
    const listLoads = vi.mocked(fetchTaxYears).mock.calls.length
    // The toast's Undo button leaves with its toast, so focus has fallen to the body.
    act(() => (document.activeElement as HTMLElement | null)?.blur())
    expect(document.activeElement).toBe(document.body)

    options.action.onAction()
    expect(vi.mocked(undoBatch)).toHaveBeenCalledWith('batch-status')
    // The list comes back with the year filed single again, and the year reloads under it.
    await waitFor(() => expect(vi.mocked(fetchTaxYears).mock.calls.length).toBe(listLoads + 1))
    await waitFor(() => expect(vi.mocked(fetchTaxBrackets)).toHaveBeenLastCalledWith(2024, 'single'))
    await waitFor(() => expect(statusText()).toBe('Filing status: Single · Change…'))
    expect(toast.success).toHaveBeenLastCalledWith('Undone — 2024 is filed Single again.')
    // …and lands on the year's chip, never left on the body.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '2024' })))
  })

  it('the Undo asks about unsaved work on the year it reloads, and an accepted answer forgets its drafts', async () => {
    renderPage('/taxes?section=inputs', { withDialogs: true })
    await readyInputs()
    await chooseStatus('Married filing separately')
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    const options = toast.success.mock.calls[0][1] as { action: { onAction: () => void } }
    await waitFor(() => expect(vi.mocked(fetchTaxBrackets)).toHaveBeenLastCalledWith(2024, 'married_separate'))
    fireEvent.change(await screen.findByLabelText('Annual Salary'), { target: { value: '$999,000' } })
    await waitFor(() => expect(sessionStorage.getItem('finance-tax-inputs-draft:2024')).not.toBeNull())
    confirmSpy.mockClear()

    options.action.onAction()
    // The Undo reloads 2024 under its old status, which replaces both editors: the same question
    // every reload door asks — and, accepted, the typing is gone on purpose (review finding 2).
    expect(confirmSpy).toHaveBeenCalledWith('Discard unsaved changes for 2024?')
    await waitFor(() => expect(sessionStorage.getItem('finance-tax-inputs-draft:2024')).toBeNull())
    await waitFor(() => expect(vi.mocked(undoBatch)).toHaveBeenCalledWith('batch-status'))
  })

  it('an Undo for a year no longer on screen asks nothing about this year’s edits', async () => {
    renderPage('/taxes?section=inputs', { withDialogs: true })
    await readyInputs()
    await chooseStatus('Married filing separately')
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    const options = toast.success.mock.calls[0][1] as { action: { onAction: () => void } }
    await waitFor(() => expect(vi.mocked(fetchTaxBrackets)).toHaveBeenLastCalledWith(2024, 'married_separate'))

    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenLastCalledWith(2023))
    await waitFor(() => expect(screen.getByText('Tax inputs — 2023')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Annual Salary'), { target: { value: '$888,000' } })
    await waitFor(() => expect(sessionStorage.getItem('finance-tax-inputs-draft:2023')).not.toBeNull())
    confirmSpy.mockClear()

    options.action.onAction()
    await waitFor(() => expect(vi.mocked(undoBatch)).toHaveBeenCalledTimes(1))
    // 2024 is not on screen, so nothing on screen reloads: 2023's typing is not asked about.
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('finance-tax-inputs-draft:2023')).not.toBeNull()
  })

  it('says a refused Undo in the server’s words', async () => {
    vi.mocked(undoBatch).mockRejectedValue(new ApiError('this change was already undone', 409))
    renderPage('/taxes?section=summary', { withDialogs: true })
    await readyInputs()
    await chooseStatus('Married filing separately')
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    const options = toast.success.mock.calls[0][1] as { action: { onAction: () => void } }
    options.action.onAction()
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('this change was already undone'))
  })

  it('preserves focus chosen while filing-status Undo is pending', async () => {
    const answer = deferred<Awaited<ReturnType<typeof undoBatch>>>()
    vi.mocked(undoBatch).mockReturnValueOnce(answer.promise)
    renderPage('/taxes?section=summary', { withDialogs: true })
    await readyInputs()
    await chooseStatus('Married filing separately')
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(vi.mocked(fetchTaxBrackets)).toHaveBeenLastCalledWith(2024, 'married_separate'))
    const options = toast.success.mock.calls[0][1] as { action: { onAction: () => Promise<unknown> } }
    screen.getByRole('button', { name: 'Change…' }).focus()
    let completion!: Promise<unknown>
    act(() => { completion = options.action.onAction() })
    const elsewhere = screen.getByRole('button', { name: '2023' })
    elsewhere.focus()
    await act(async () => {
      answer.reject(new ApiError('this change was already undone', 409))
      await completion
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    })
    expect(toast.error).toHaveBeenCalledWith('this change was already undone')
    expect(document.activeElement).toBe(elsewhere)
  })

  it('a status flip refetches the all-years trend — the composition follows the new status', async () => {
    renderPage('/taxes?section=summary', { withDialogs: true })
    await readyInputs()
    await waitFor(() => expect(vi.mocked(fetchAllTaxSummaries)).toHaveBeenCalledTimes(1))

    await chooseStatus('Married filing jointly')

    // The flip moves the engine's answer for the year (possibly to a refusal), which moves
    // that year's column in the all-years trend too — CompositionPanel must refetch
    // (2026-08-31 review round; the bug predated the split).
    await waitFor(() => expect(vi.mocked(fetchAllTaxSummaries)).toHaveBeenCalledTimes(2))
  })

  it('neither asks nor sends when the year’s own status stays chosen', async () => {
    renderPage('/taxes?section=summary', { withDialogs: true })
    await readyInputs()

    openStatus()
    expect(within(statusDialog()).getByRole('radio', { name: /^Single/ })).toHaveProperty('checked', true)
    expect(
      within(statusDialog()).getByRole('button', { name: 'Change to…' }).getAttribute('aria-disabled') === 'true',
    ).toBe(true)
    fireEvent.click(within(statusDialog()).getByRole('button', { name: 'Keep Single' }))
    expect(screen.queryByRole('dialog', { name: /^Filing status for / })).toBeNull()
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(vi.mocked(patchTaxYear)).not.toHaveBeenCalled()
    expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledTimes(1)
  })

  // "Keep {status}" stays live while a change is on the wire, and a close made then is no change: only the
  // change's own close — which finds the PATCH settled — says "Changed" (2026-12-09 dialog polish spec §6.1,
  // review A3). jsdom has no Element.animate, and without it the dialog layer keeps no exit copy: stubbed here.
  it('a Keep pressed while the change is on the wire plays no "Changed"; the change that closes it does', async () => {
    Object.defineProperty(HTMLElement.prototype, 'animate', { value: () => ({}), configurable: true, writable: true })
    const beating = () => document.querySelector('.dialog-layer.is-beating')
    const successWord = () => document.querySelector('.dialog-layer .busy-button.is-success .busy-button-label')?.textContent ?? null
    try {
      const gate = deferred<Awaited<ReturnType<typeof patchTaxYear>>>()
      vi.mocked(patchTaxYear).mockReturnValueOnce(gate.promise)
      renderPage('/taxes?section=summary', { withDialogs: true })
      await readyInputs()
      await chooseStatus('Married filing jointly')
      await waitFor(() => expect(changeTo('Married filing jointly').getAttribute('aria-busy')).toBe('true'))
      fireEvent.click(within(statusDialog()).getByRole('button', { name: 'Keep Single' }))
      expect(screen.queryByRole('dialog', { name: /^Filing status for / })).toBeNull()
      expect(document.querySelector('.dialog-layer.is-leaving')).not.toBeNull()
      expect(beating()).toBeNull()
      expect(successWord()).toBeNull()
      await act(async () => gate.resolve({
        year: { year: 2024, notes: null, input_count: 21, bracket_count: 42, filing_status: 'married_joint' },
        batchId: 'batch-status',
      }))
      await waitFor(() => expect(statusText()).toBe('Filing status: Married filing jointly · Change…'))
      expect(successWord()).toBeNull()

      await chooseStatus('Single')
      await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Filing status for / })).toBeNull())
      expect(beating()).not.toBeNull()
      expect(successWord()).toBe('Changed')
    } finally {
      delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
    }
  })

  it('asks before a status change that would discard typed work', async () => {
    confirmSpy.mockReturnValue(false)
    renderPage('/taxes?section=inputs', { withDialogs: true })
    await readyInputs()
    fireEvent.change(salary(), { target: { value: '999' } })

    await chooseStatus('Married filing jointly')
    // The same question the other four reload doors ask — a status flip replaces both
    // editors' payloads, so unsaved work is gone the moment it starts.
    expect(confirmSpy).toHaveBeenCalledWith('Discard unsaved changes for 2024?')
    expect(vi.mocked(patchTaxYear)).not.toHaveBeenCalled()
    expect(salary().value).toBe('$999.00')
  })

  it('surfaces a status failure verbatim and leaves the year alone', async () => {
    vi.mocked(patchTaxYear).mockRejectedValue(
      new ApiError('filing_status must be one of single, married_joint, married_separate', 422),
    )
    renderPage('/taxes?section=summary', { withDialogs: true })
    await readyInputs()

    await chooseStatus('Married filing separately')
    // Verbatim in the page's own banner beside the year — and, since decision D22, repeated in
    // the dialog the change was pressed in (the page's banner is under its scrim).
    const said = await screen.findAllByText(
      'filing_status must be one of single, married_joint, married_separate',
    )
    expect(said.filter((element) => element.closest('.dialog-layer') === null)).toHaveLength(1)
    expect(said.filter((element) => element.closest('[role="dialog"]') !== null)).toHaveLength(1)
    // Nothing was reloaded, the text still reads the row the server has, and no Undo is offered.
    expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.filing-status-now')?.textContent).toBe('Filing status: Single')
    expect(screen.getByRole('dialog', { name: 'Filing status for 2024' })).toBeTruthy()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('keeps a status refusal an ALERT beside the year, not the frame stale line', async () => {
    vi.mocked(patchTaxYear).mockRejectedValue(new ApiError('filing_status is not settable', 422))
    renderPage('/taxes?section=inputs', { withDialogs: true })
    await readyInputs()

    await chooseStatus('Married filing jointly')

    // The PATCH changed nothing, so "Showing earlier data" — the year LIST's grammar —
    // would be a lie about it. The year's own bucket keeps the assertive banner (the dialog's
    // repeat of it, decision D22, is the other alert).
    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2))
    const banner = screen.getAllByRole('alert').find((alert) => alert.closest('.dialog-layer') === null)
    expect(banner?.textContent).toContain('filing_status is not settable')
    expect(screen.queryByText(/showing earlier data/i)).toBeNull()
    // ...and the year it is about is still on screen behind it.
    expect(salary().value).toBe('$200,000.00')
  })

  // Decision D22: the page's banner beside the year is under the dialog's scrim, in the inert page,
  // so a change refused from the dialog is said in it too — only as the answer to a press there.
  it('says a refused change in the server’s words inside the dialog, open with the choice kept (D22)', async () => {
    vi.mocked(patchTaxYear).mockRejectedValue(new ApiError('filing_status is not settable', 422))
    renderPage('/taxes?section=summary', { withDialogs: true })
    await readyInputs()

    await chooseStatus('Married filing jointly')
    const inDialog = await within(statusDialog()).findByRole('alert')
    expect(inDialog.textContent).toBe('filing_status is not settable')
    expect(
      within(statusDialog()).getByRole('radio', { name: /^Married filing jointly/ }),
    ).toHaveProperty('checked', true)
    expect(changeTo('Married filing jointly')).toBeTruthy()
    expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledTimes(1)
  })

  it('says the page’s own sentence in the dialog when the network loses a status change (D22)', async () => {
    vi.mocked(patchTaxYear).mockRejectedValue(new TypeError('Failed to fetch'))
    renderPage('/taxes?section=summary', { withDialogs: true })
    await readyInputs()

    await chooseStatus('Married filing separately')
    expect((await within(statusDialog()).findByRole('alert')).textContent).toBe(
      'Failed to set the filing status for 2024',
    )
    expect(
      within(statusDialog()).getByRole('radio', { name: /^Married filing separately/ }),
    ).toHaveProperty('checked', true)
  })

  it('keeps a sentence the year already had out of the dialog (D22)', async () => {
    vi.mocked(fetchTaxInputs).mockRejectedValue(new ApiError('tax year unavailable', 503))
    renderPage('/taxes?section=summary', { withDialogs: true })
    expect((await screen.findByRole('alert')).textContent).toContain("Couldn't load tax year 2024")

    openStatus()
    await waitFor(() => expect(statusDialog().textContent).not.toMatch(/Reading what/))
    expect(within(statusDialog()).queryByRole('alert')).toBeNull()
  })

  it('opens clean after a refusal, while the page’s banner still says it (D22)', async () => {
    vi.mocked(patchTaxYear).mockRejectedValue(new ApiError('filing_status is not settable', 422))
    renderPage('/taxes?section=summary', { withDialogs: true })
    await readyInputs()
    await chooseStatus('Married filing jointly')
    await within(statusDialog()).findByRole('alert')
    fireEvent.click(within(statusDialog()).getByRole('button', { name: 'Keep Single' }))
    expect(screen.queryByRole('dialog', { name: /^Filing status for / })).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain('filing_status is not settable')

    openStatus()
    await waitFor(() => expect(statusDialog().textContent).not.toMatch(/Reading what/))
    expect(within(statusDialog()).queryByRole('alert')).toBeNull()
    // The page's banner is the year's own and stays.
    expect(screen.getByRole('alert').textContent).toContain('filing_status is not settable')
  })

  it('stands the California community-property caveat under MFS only', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([
      { ...year2024, filing_status: 'married_separate' },
    ])
    renderPage('/taxes?section=summary', { withDialogs: true })
    await readyInputs()

    // Verbatim, and not dismissible: an MFS calculation without Form-8958 community-income
    // splitting is wrong in California, so the sentence stays wherever the number is.
    expect(screen.getByText(CA_CAVEAT)).toBeTruthy()
    // The frame's subheader (2026-09-13 polish spec §12): under the title, above the sticky row.
    expect(screen.getByText(CA_CAVEAT).closest('.page-frame-subheader')).toBeTruthy()

    await chooseStatus('Married filing jointly')
    await waitFor(() => expect(screen.queryByText(CA_CAVEAT)).toBeNull())
  })

  it('splits the per-person inputs into named columns on a married year', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
    renderPage('/taxes?section=inputs')

    expect(await screen.findByLabelText('Annual Salary — Alex')).toBeTruthy()
    expect(screen.getByLabelText('Annual Salary — Sam')).toBeTruthy()
    // One request, not two: the person columns ride on the inputs payload, so the page never
    // spends a second round trip on a roster the server has already narrowed for it.
    expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledTimes(1)
  })

  it('keeps one column when the year payload carries fewer than two people', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedNoRosterFor(year))
    renderPage('/taxes?section=summary')

    // The honest degrade is today's layout — whose unqualified per-person writes the server
    // still resolves onto the primary person — and it is not an error.
    expect(await readyInputs()).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('re-seeds the inputs form when a status flip brings a second column', async () => {
    vi.mocked(fetchTaxInputs)
      .mockResolvedValueOnce(inputsFor(2024))
      .mockResolvedValueOnce(marriedInputsFor(2024))
    renderPage('/taxes?section=inputs', { withDialogs: true })
    await readyInputs()

    await chooseStatus('Married filing jointly')

    // The editors are keyed by year AND status, so a flip REMOUNTS them: their value maps are
    // keyed by cell id, and a one-column year's ids are not a two-column year's — left
    // mounted, every new box would read blank.
    const partner = (await screen.findByLabelText('Annual Salary — Sam')) as HTMLInputElement
    expect(partner.value).toBe('$90,000.00')
  })

  it('leaves the year’s own tables in place when another status tab saves', async () => {
    // An MFJ tab opened from a year still filed single: the tab's own tables are empty.
    vi.mocked(fetchTaxBrackets).mockImplementation(async (year: number, status) => ({
      ...bracketsFor(year),
      filing_status: status,
      statuses_with_rows: ['single', 'married_joint'],
      jurisdictions:
        status === 'single'
          ? bracketsFor(year).jurisdictions
          : {
              federal: [], state: [], medicare: [],
              social_security: [], disability: [], capital_gains: [],
            },
    }))
    // The echo of a one-jurisdiction save still carries the whole year+status payload —
    // including a STATE table this editor never asked about.
    vi.mocked(putTaxBrackets).mockImplementation(async (year: number, body) => ({
      ...bracketsFor(year),
      filing_status: body.filing_status,
      statuses_with_rows: ['single', 'married_joint'],
      jurisdictions: {
        federal: [{ bracket_index: 1, rate: '0.1000', threshold: '0.00' }],
        state: [{ bracket_index: 1, rate: '0.0930', threshold: '0.00' }],
        medicare: [], social_security: [], disability: [], capital_gains: [],
      },
    }))
    renderPage('/taxes?section=tables')
    await readyInputs()

    // Scoped: the editor's own status tabs ("Tables for status"), not the year's status.
    const tabs = within(screen.getByRole('group', { name: 'Tables for status' }))
    fireEvent.click(tabs.getByRole('button', { name: 'Married filing jointly' }))
    await waitFor(() =>
      expect(vi.mocked(fetchTaxBrackets)).toHaveBeenCalledWith(2024, 'married_joint'),
    )
    await screen.findByText('No brackets for Federal.')

    fireEvent.click(screen.getByRole('button', { name: 'Add Federal bracket' }))
    fireEvent.change(screen.getByLabelText('Federal bracket 1 rate (%)'), { target: { value: '10' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Federal brackets' }))
    await waitFor(() =>
      expect(screen.getByLabelText('Federal bracket 1 rate (%)')).toBeTruthy(),
    )
    // A save re-syncs THAT table only. `detail.brackets` is the YEAR's tables, so an echo
    // from another status must not replace it — adopting it would remount this editor on the
    // page's key and throw away every other jurisdiction's half-edited rows with it.
    expect(screen.getByText('No brackets for State.')).toBeTruthy()
    await waitFor(() => expect(vi.mocked(fetchTaxSummary)).toHaveBeenCalledTimes(2))
  })

  it('replaces the waterfall with a way out when the status has no tables', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxSummary).mockResolvedValue(
      missingSummaryFor(2024, ['federal', 'state', 'capital_gains']),
    )
    renderPage('/taxes?section=summary')

    expect(
      await screen.findByText('No Married filing jointly bracket tables for 2024'),
    ).toBeTruthy()
    // The jurisdictions are named with the SAME labels the editor heads its tables with.
    expect(screen.getByText('Federal, State, Capital gains')).toBeTruthy()
    // The waterfall is what goes — and the trend feed is empty in this fixture, so no chart
    // is left on the page at all.
    await waitFor(() => expect(screen.queryAllByTestId('echart')).toHaveLength(0))
    expect(screen.queryByText(/Marginal rates —/)).toBeNull()
    // The tiles stay, reading em-dashes: the engine sent no figures, and inventing zeros
    // would be exactly the confidently-wrong answer it refused to compute.
    expect(screen.getByText('Total tax')).toBeTruthy()
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(4)
    expect(screen.queryByText('By jurisdiction')).toBeNull()
  })

  it('offers a single year the rates, not a clone of its own tables', async () => {
    // 4g (2026-09-09): a single year the user is LIVING IN refuses when its core tables
    // are missing, and it has nothing to clone from - the married copy would read "clone
    // 2026's single-filer tables" at a single-filer year.
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'single' }])
    vi.mocked(fetchTaxSummary).mockResolvedValue(
      missingSummaryFor(2024, ['federal', 'state', 'capital_gains']),
    )
    renderPage('/taxes?section=summary')

    expect(await screen.findByText('No Single bracket tables for 2024')).toBeTruthy()
    expect(screen.getByText(/the IRS and the Franchise Tax Board publish them/)).toBeTruthy()
    expect(screen.queryByText(/clone/i)).toBeNull()
    // Same refusal shape as a married year: em-dashes, no waterfall, no jurisdiction table.
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(4)
    expect(screen.queryByText('By jurisdiction')).toBeNull()
  })

  it('draws the waterfall as usual when the flag list came back empty', async () => {
    const complete = summaryFor(2024)
    complete.brackets_missing_for_status = []
    vi.mocked(fetchTaxSummary).mockResolvedValue(complete)
    renderPage('/taxes?section=summary')

    // An empty list is a COMPLETE year, not a missing one. (The heading's &apos; entity is
    // an apostrophe in the DOM, so the pin is written with a plain one.)
    expect(await screen.findByText("Where 2024's gross income went")).toBeTruthy()
    expect(screen.queryByText(/bracket tables for 2024/)).toBeNull()
  })

  it('drops a flagged year out of the trend and names it underneath', async () => {
    vi.mocked(fetchAllTaxSummaries).mockResolvedValue({
      years: [summaryFor(2024)],
      incomplete: [
        { year: 2026, filing_status: 'married_joint', brackets_missing_for_status: ['federal'] },
      ],
    })
    renderPage('/taxes?section=summary')

    // The feed keeps a refusal year OUT of `years` — it carries no sections at all, so a
    // column for it would be a lie the chart builder could not even draw — and names it in
    // `incomplete` instead. The chart shows what was computed; the note shows what was not.
    await waitFor(() => expect(trendCategories()).toBe('2024'))
    expect(screen.getByText(/Not charted: 2026/)).toBeTruthy()
  })

  it('says why the trend is empty when every year is flagged', async () => {
    vi.mocked(fetchAllTaxSummaries).mockResolvedValue({
      years: [],
      incomplete: [
        { year: 2024, filing_status: 'married_joint', brackets_missing_for_status: ['federal'] },
      ],
    })
    renderPage('/taxes?section=summary')

    // Distinct from "no years with stored inputs": there ARE years, they simply cannot be
    // compared yet.
    expect(
      await screen.findByText(/every year with stored inputs is missing bracket tables/i),
    ).toBeTruthy()
    expect(screen.queryByText(/no years with stored inputs/i)).toBeNull()
    // "Click a year's bar to expand its tax breakdown" is an affordance for bars that
    // were never drawn. The note that EXPLAINS the emptiness stays — that is what a
    // reader wants under an empty sentence.
    expect(screen.queryByText(/Click a year.s bar to expand/i)).toBeNull()
    expect(screen.getByText(/Not charted: 2024/)).toBeTruthy()
  })
})

describe('TaxesPage — snapshot cache (2026-08-27 spec §1)', () => {
  /** The detail payload for one year, shaped exactly as the page stores it. */
  function detailFor(year: number, totalTax: string) {
    const summary = summaryFor(year)
    summary.totals.total_tax = totalTax
    return { inputs: inputsFor(year), brackets: bracketsFor(year), summary }
  }

  /** The year list and the latest year's detail, keyed exactly as the page keys them. */
  function seedBoth(): void {
    setSnapshot('taxes:years', [year2023, year2024])
    setSnapshot('taxes:detail:2024:single', detailFor(2024, '77777.77'))
  }

  /** Holds all four year-scoped requests pending: what is on screen came from the seeds. */
  function pendAll(): void {
    const pending = () => new Promise<never>(() => {})
    vi.mocked(fetchTaxYears).mockImplementation(pending)
    vi.mocked(fetchTaxInputs).mockImplementation(pending)
    vi.mocked(fetchTaxBrackets).mockImplementation(pending)
    vi.mocked(fetchTaxSummary).mockImplementation(pending)
  }

  it('paints the year chips AND the detail panel before any fetch resolves', () => {
    seedBoth()
    pendAll()
    renderPage('/taxes?section=inputs')
    // Both chips are up from the list seed...
    expect(screen.getByRole('button', { name: '2024' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '2023' })).toBeTruthy()
    // ...and the latest year's editors and totals from the detail seed.
    expect(salary().value).toBe('$200,000.00')
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    expect(screen.getByText('$77,777.77')).toBeTruthy()
    // The new-year box is seeded off the cached latest year, not left blank.
    expect(newYearInput().value).toBe('2025')
    // Both revalidations still went out.
    expect(vi.mocked(fetchTaxYears)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2024)
  })

  // The seed replicates the load's pick: the newest year WITH inputs (defaultTaxYear), so a
  // cached list whose newest year has only its tables does not seed a page of zeros.
  it('seeds the newest year with inputs from the cached list, before any fetch resolves', () => {
    setSnapshot('taxes:years', [year2023, year2024, year2025])
    setSnapshot('taxes:detail:2024:single', detailFor(2024, '77777.77'))
    pendAll()
    renderPage('/taxes?section=summary')
    expect(screen.getByRole('button', { name: '2024' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('$77,777.77')).toBeTruthy()
    expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2024)
    expect(vi.mocked(fetchTaxInputs)).not.toHaveBeenCalledWith(2025)
    // The new-year box still counts from the newest year, inputs or not.
    expect(newYearInput().value).toBe('2026')
  })

  it('a changed revalidation summary updates the totals', async () => {
    seedBoth()
    const fresher = summaryFor(2024)
    fresher.totals.total_tax = '88888.88'
    vi.mocked(fetchTaxSummary).mockResolvedValue(fresher)
    renderPage('/taxes?section=summary')
    expect(screen.getByText('$77,777.77')).toBeTruthy()
    expect(await screen.findByText('$88,888.88')).toBeTruthy()
  })

  it('flips to a seeded second year and paints its detail before its fetch resolves', async () => {
    seedBoth()
    setSnapshot('taxes:detail:2023:single', detailFor(2023, '11111.11'))
    renderPage('/taxes?section=summary')
    await waitFor(() => expect(fetchTaxSummary).toHaveBeenCalledWith(2024))
    // The 2023 requests never answer, so only the seed can put its number on screen.
    pendAll()
    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    expect(screen.getByText('$11,111.11')).toBeTruthy()
  })

  it('paints a compared year’s Filing status view at once on a revisit, and still asks again', () => {
    seedBoth()
    setSnapshot('taxes:comparison:2024:single', unmarriedByDate(2024))
    pendAll()
    vi.mocked(fetchFilingComparison).mockImplementation(() => new Promise<never>(() => {}))
    renderPage('/taxes?section=filing')
    expect(screen.getByRole('heading', { name: /^Filing status — 2024/ })).toBeTruthy()
    expect(screen.getByText('You weren’t married on Dec 31, 2024, so Single is your only filing status.')).toBeTruthy()
    expect(screen.queryByText('Loading the filing-status comparison…')).toBeNull()
    expect(fetchFilingComparison).toHaveBeenCalledWith(2024)
  })

  it('paints a compared year’s answer at once when its chip is clicked', async () => {
    seedBoth()
    setSnapshot('taxes:detail:2023:single', detailFor(2023, '11111.11'))
    setSnapshot('taxes:comparison:2023:single', unmarriedByDate(2023))
    renderPage('/taxes?section=filing')
    expect(await screen.findByRole('heading', { name: /^Filing status — 2024/ })).toBeTruthy()
    // The 2023 requests never answer, so only the snapshots can put its answer on screen.
    pendAll()
    vi.mocked(fetchFilingComparison).mockImplementation(() => new Promise<never>(() => {}))
    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    expect(screen.getByRole('heading', { name: /^Filing status — 2023/ })).toBeTruthy()
    expect(screen.getByText('You weren’t married on Dec 31, 2023, so Single is your only filing status.')).toBeTruthy()
    expect(fetchFilingComparison).toHaveBeenLastCalledWith(2023)
  })

  it('never paints a snapshot taken under another status', () => {
    seedBoth()
    // The same year, compared while it was filed jointly.
    setSnapshot('taxes:comparison:2024:married_joint', separateWins(2024))
    pendAll()
    vi.mocked(fetchFilingComparison).mockImplementation(() => new Promise<never>(() => {}))
    renderPage('/taxes?section=filing')
    expect(screen.getByText('Loading the filing-status comparison…')).toBeTruthy()
    expect(screen.queryByText(/^File separately for 2024/)).toBeNull()
  })

  it('keeps the newest answer as the year’s snapshot', async () => {
    renderPage('/taxes?section=filing')
    expect(await screen.findByRole('heading', { name: /^Filing status — 2024/ })).toBeTruthy()
    cleanup()
    // A revisit, with every request held: the answer the first visit landed is what paints.
    pendAll()
    vi.mocked(fetchFilingComparison).mockImplementation(() => new Promise<never>(() => {}))
    renderPage('/taxes?section=filing')
    expect(screen.getByRole('heading', { name: /^Filing status — 2024/ })).toBeTruthy()
    expect(screen.getByText(/^Married on or before Dec 31, 2024\?/)).toBeTruthy()
  })

  it('settles a byte-identical EMPTY year list instead of waiting forever', async () => {
    setSnapshot('taxes:years', [])
    vi.mocked(fetchTaxYears).mockResolvedValue([])
    renderPage('/taxes?section=summary')
    await waitFor(() => expect(fetchTaxYears).toHaveBeenCalledTimes(1))
    await act(async () => {})
    // Nothing to select and nothing to load — the new-year form IS the page, and the
    // equality skip still has to release the detail flag (no year fetch will).
    expect(screen.getByText('No tax years yet — create one to start.')).toBeTruthy()
    expect(screen.queryByText('Loading…')).toBeNull()
  })
})

describe('TaxesPage — section order (2026-08-31 audit)', () => {
  it('groups the year answers in Summary and preserves input drafts through task views', async () => {
    const thisYear = new Date().getFullYear()
    vi.mocked(fetchTaxYears).mockResolvedValue([
      { year: thisYear, notes: null, input_count: 21, bracket_count: 42, filing_status: 'single' },
    ])
    renderPage('/taxes?section=summary')
    const willIOwe = await screen.findByText(`Will I owe? — ${thisYear}`)
    const totals = screen.getByText(`Totals — ${thisYear}`)
    const marginal = screen.getByText(`Marginal rates — ${thisYear}`)
    const trend = screen.getByText('Tax composition by year')
    expectInDocumentOrder(totals, willIOwe, marginal, trend)
    for (const title of [marginal, trend]) {
      expect(title.closest('.chart-card-header')?.querySelector('.chart-card-row-export')).toBeTruthy()
    }
    expect(screen.queryByTestId('whatif-panel')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'What-if' }))
    expect(await screen.findByTestId('whatif-panel')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    fireEvent.change(await screen.findByLabelText('Annual Salary'), { target: { value: '432100' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Tax tables' }))
    expect(await screen.findByLabelText('Federal bracket 1 rate (%)')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    expect(salary().value).toBe('$432,100.00')
  })
})

describe('TaxesPage — scope row and year menu (2026-09-13 polish spec §11–12)', () => {
  it('puts the year chips and the filing status in the sticky scope row, wired to the same handlers', async () => {
    renderPage('/taxes?section=summary', { withDialogs: true })
    await readyInputs()
    const scope = document.querySelector('.page-frame-scope') as HTMLElement
    expect(scope).toBeTruthy()
    // The year card is gone from the body: no "Tax year" heading, no <details>.
    expect(screen.queryByRole('heading', { name: 'Tax year' })).toBeNull()
    expect(document.querySelector('.tax-year-management')).toBeNull()

    // Chips inside the row, with the same title and pressed state the card's had.
    const chips = () => within(scope).getByRole('group', { name: 'Tax year' })
    expect(within(chips()).getByRole('button', { name: '2024' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(chips()).getByRole('button', { name: '2023' }).getAttribute('title')).toBe('21 inputs · 42 brackets')
    // A chip click is the same door as before: three payloads for the new year.
    fireEvent.click(within(chips()).getByRole('button', { name: '2023' }))
    await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2023))
    expect(within(chips()).getByRole('button', { name: '2023' }).getAttribute('aria-pressed')).toBe('true')

    // The filing status sits beside it as text with a Change… door (2026-09-23 spec §W8), and
    // its dialog PATCHes the SELECTED year — once the year's load has landed (the confirm is shut
    // while a year is loading, as the old control was).
    expect(within(scope).getByText(/^Filing status:/).closest('.filing-status-menu')).toBeTruthy()
    fireEvent.click(within(scope).getByRole('button', { name: 'Change…' }))
    const dialog = screen.getByRole('dialog', { name: 'Filing status for 2023' })
    fireEvent.click(within(dialog).getByRole('radio', { name: /^Married filing jointly/ }))
    const confirm = () =>
      within(dialog).getByRole('button', { name: 'Change to Married filing jointly' }) as HTMLButtonElement
    await waitFor(() => expect(confirm().getAttribute('aria-disabled') === 'true').toBe(false))
    fireEvent.click(confirm())
    await waitFor(() => expect(vi.mocked(patchTaxYear)).toHaveBeenCalledWith(2023, { filing_status: 'married_joint' }))
  })

  it('creates a year from the New tax year dialog and closes it; Escape dismisses it', async () => {
    vi.mocked(fetchTaxYears)
      .mockResolvedValueOnce([year2023, year2024])
      .mockResolvedValueOnce([year2023, year2024, year2025])
    renderPage('/taxes?section=summary', { withDialogs: true })
    await readyInputs()

    // Shut until asked: the page's primary action lives in the title row (spec §11, audit A3).
    expect(screen.queryByRole('dialog', { name: 'New tax year' })).toBeNull()
    const trigger = screen.getByRole('button', { name: 'New tax year…' })
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog')
    expect(trigger.closest('.page-frame-actions')).toBeTruthy()
    fireEvent.click(trigger)
    // A small dialog over the page now, where the anchored popover was (2026-12-09 dialog
    // surfaces spec §4 #16); the trigger stays in the title row.
    const dialog = screen.getByRole('dialog', { name: 'New tax year' })
    expect(dialog.classList.contains('dialog-s')).toBe(true)
    expect(dialog.closest('.page-frame-actions')).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect((within(dialog).getByLabelText('New year') as HTMLInputElement).value).toBe('2025')
    // The create hint names what is copied: the newest year's Single tables and their deductions
    // & credits (2026-12-07 filing-status spec §10.3; createYear clones Single only).
    expect(
      within(dialog).getByText(
        'Copies the newest year’s Single tables and deductions & credits; update both for the new year in Tax tables.',
      ),
    ).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Create year' }))
    await waitFor(() => expect(vi.mocked(cloneBrackets)).toHaveBeenCalledWith(2025, 2024))
    // Created: the dialog closes and the page is on the new year.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New tax year' })).toBeNull())
    expect(await screen.findByRole('button', { name: '2025' })).toBeTruthy()

    // Escape dismisses it (the dialog layer's own Escape).
    fireEvent.click(screen.getByRole('button', { name: 'New tax year…' }))
    const reopened = screen.getByRole('dialog', { name: 'New tax year' })
    fireEvent.keyDown(within(reopened).getByLabelText('New year'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New tax year' })).toBeNull())
  })

  // The year exists once its request answers, and the box moves on to the next year then — while the year list
  // still reloads and the dialog stays. Its exit copy says "Created" over the year that was created, as the
  // reader submitted it (2026-12-09 dialog polish spec §6.1, review B). jsdom has no Element.animate, and without
  // it the dialog layer keeps no exit copy: stubbed here.
  it('says "Created" over the year that was created, never over the next one the box already offers', async () => {
    Object.defineProperty(HTMLElement.prototype, 'animate', { value: () => ({}), configurable: true, writable: true })
    try {
      const years = deferred<TaxYearOut[]>()
      vi.mocked(fetchTaxYears)
        .mockResolvedValueOnce([year2023, year2024])
        .mockReturnValueOnce(years.promise)
      renderPage('/taxes?section=summary', { withDialogs: true })
      await readyInputs()
      fireEvent.click(screen.getByRole('button', { name: 'New tax year…' }))
      const dialog = screen.getByRole('dialog', { name: 'New tax year' })
      const box = within(dialog).getByLabelText('New year') as HTMLInputElement
      expect(box.value).toBe('2025')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Create year' }))
      await waitFor(() => expect(box.value).toBe('2026'))
      expect(screen.getByRole('dialog', { name: 'New tax year' })).toBe(dialog)

      await act(async () => years.resolve([year2023, year2024, year2025]))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New tax year' })).toBeNull())
      const copy = document.querySelector('.dialog-layer.is-beating > .dialog') as HTMLElement
      expect((copy.querySelector('input') as HTMLInputElement).value).toBe('2025')
      expect(copy.querySelector('.busy-button.is-success .busy-button-label')?.textContent).toBe('Created')
    } finally {
      delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
    }
  })

  it('lands the caret on New tax year… once Create has closed its dialog, with the new year loading behind it', async () => {
    // Browser focus rules (dialog surfaces, review decision I7): the inert page takes no caret
    // while the dialog is up, so the trigger can only take it once the dialog has gone.
    const restoreFocus = installRealisticFocus()
    try {
      vi.mocked(fetchTaxYears)
        .mockResolvedValueOnce([year2023, year2024])
        .mockResolvedValueOnce([year2023, year2024, year2025])
      renderPage('/taxes?section=summary', { withDialogs: true })
      await readyInputs()
      const trigger = screen.getByRole('button', { name: 'New tax year…' })
      fireEvent.click(trigger)
      expect(trigger.closest('[inert]')).not.toBeNull()
      expect(document.activeElement).toBe(screen.getByLabelText('New year'))

      fireEvent.click(within(screen.getByRole('dialog', { name: 'New tax year' })).getByRole('button', { name: 'Create year' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New tax year' })).toBeNull())
      expect(trigger.closest('[inert]')).toBeNull()
      expect(document.activeElement).toBe(trigger)
      // …and it stays there while the page moves onto the year it made.
      expect(await screen.findByRole('button', { name: '2025' })).toBeTruthy()
      await waitFor(() => expect(vi.mocked(fetchTaxInputs)).toHaveBeenCalledWith(2025))
      expect(document.activeElement).toBe(trigger)
    } finally {
      restoreFocus()
    }
  })

  it('a delete accepted while create is in flight or after a year switch cannot run', async () => {
    const gate = deferred<TaxBracketsCloneOut>()
    vi.mocked(cloneBrackets).mockReturnValueOnce(gate.promise)
    renderPage('/taxes?section=summary')
    await readyInputs()
    fireEvent.click(deleteYearButton())
    fireEvent.click(createYearButton())
    await waitFor(() => expect(cloneBrackets).toHaveBeenCalled())
    fireEvent.click(confirmDeleteButton())
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(deleteTaxYear).not.toHaveBeenCalled()
    await act(async () => { gate.resolve(cloneFor(2025)) })
    await waitFor(() => expect(deleteYearButton().getAttribute('aria-disabled')).not.toBe('true'))
    fireEvent.click(deleteYearButton())
    const accepted = confirmDeleteButton()
    fireEvent.click(within(document.querySelector('.page-frame-scope') as HTMLElement).getByRole('button', { name: '2023' }))
    await waitFor(() => expect(fetchTaxInputs).toHaveBeenLastCalledWith(2023))
    fireEvent.click(accepted)
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(deleteTaxYear).not.toHaveBeenCalled()
  })

  it('switches views from a panel’s door and writes ?section= like a tab does', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxSummary).mockImplementation(async (year: number) => ({
      ...summaryFor(year),
      brackets_missing_for_status: ['federal', 'state'],
    }))
    renderPage('/taxes?section=summary')

    // The summary's missing-tables call to action carries the door (spec §14).
    fireEvent.click(await screen.findByRole('button', { name: 'Open Tax tables' }))
    expect(await screen.findByLabelText('Federal bracket 1 rate (%)')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Tax tables' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByTestId('location').textContent).toContain('section=tables')
  })
})

/** The year menu's dialog — opened when a helper needs what is inside it (the year box, Create,
 *  the delete door). Idempotent: a dialog already open is left alone. Mounted on open, so the year
 *  box is there exactly while it is open — in the dialog layer, or inline without one. */
function openYearManagement() {
  if (document.getElementById('new-tax-year') === null) {
    fireEvent.click(screen.getByRole('button', { name: 'New tax year…' }))
  }
}
function newYearInput() { openYearManagement(); return screen.getByLabelText('New year') as HTMLInputElement }
function createYearButton() { openYearManagement(); return screen.getByRole('button', { name: /create year/i }) }
/** The delete question's accept button, "Delete {year}": the delete itself (TaxYearMenu's anchored confirm). */
function confirmDeleteButton() { return screen.getByRole('button', { name: /^Delete \d{4}$/ }) as HTMLButtonElement }
async function readyInputs() { const current = (await screen.findByRole('tab', { selected: true })).textContent!; fireEvent.click(screen.getByRole('tab', { name: 'Inputs' })); const field = await screen.findByLabelText('Annual Salary'); fireEvent.click(screen.getByRole('tab', { name: current })); return field }

describe('TaxesPage — the Filing status view (2026-12-07 filing-status spec §12)', () => {
  const searchOf = () =>
    new URLSearchParams(screen.getByTestId('location').textContent?.split('?')[1] ?? '')
  const filingHeading = (year: number) =>
    screen.findByRole('heading', { name: new RegExp(`^Filing status — ${year}`) })

  it('lists five views: Filing status second, What-if last', async () => {
    renderPage('/taxes?section=summary')
    await readyInputs()
    const views = within(screen.getByRole('tablist', { name: 'Taxes views' }))
    expect(views.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Summary',
      'Filing status',
      'Inputs',
      'Tax tables',
      'What-if',
    ])
  })

  it('opens on ?section=filing and asks for the selected year’s comparison', async () => {
    renderPage('/taxes?section=filing')
    expect(await filingHeading(2024)).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Filing status' }).getAttribute('aria-selected')).toBe('true')
    // The default answer: a Single year with no marriage date asks for one.
    const line = screen.getByText(/^Married on or before Dec 31, 2024\?/)
    expect(within(line).getByRole('link', { name: 'Open Settings → Household' }).getAttribute('href')).toBe(
      '/settings?section=household#household',
    )
    expect(fetchFilingComparison).toHaveBeenCalledWith(2024)
  })

  it.each(['?whatif=sale%3A7%3A40', '?whatif-lot=7', '?sale_ticker=ACME', '?espp_lot=7'])(
    'still lands %s on What-if',
    async (query) => {
      renderPage(`/taxes${query}`)
      expect(await screen.findByTestId('whatif-panel')).toBeTruthy()
      expect(screen.getByRole('tab', { name: 'What-if' }).getAttribute('aria-selected')).toBe('true')
    },
  )

  it('asks for the new year’s comparison on a year switch', async () => {
    renderPage('/taxes?section=filing')
    expect(await filingHeading(2024)).toBeTruthy()
    expect(fetchFilingComparison).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    expect(await filingHeading(2023)).toBeTruthy()
    expect(fetchFilingComparison).toHaveBeenLastCalledWith(2023)
  })

  it('drops an answer for a year it has left', async () => {
    const old = deferred<Awaited<ReturnType<typeof fetchFilingComparison>>>()
    vi.mocked(fetchFilingComparison).mockImplementation((year: number) =>
      year === 2024 ? old.promise : Promise.resolve(noDateSingle(year)),
    )
    renderPage('/taxes?section=filing')
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledWith(2024))
    fireEvent.click(await screen.findByRole('button', { name: '2023' }))
    expect(await filingHeading(2023)).toBeTruthy()

    await act(async () => old.resolve(separateWins(2024)))
    expect(screen.queryByRole('heading', { name: /^Filing status — 2024/ })).toBeNull()
    expect(screen.getByRole('heading', { name: /^Filing status — 2023/ })).toBeTruthy()
  })

  it('asks again after an inputs save, and after a table save on another status’ tab', async () => {
    vi.mocked(fetchTaxBrackets).mockImplementation(async (year, status) => ({
      ...bracketsFor(year),
      filing_status: status,
      statuses_with_rows: ['single', 'married_joint'],
    }))
    vi.mocked(putTaxBrackets).mockImplementation(async (year, body) => ({
      ...bracketsFor(year),
      filing_status: body.filing_status,
      statuses_with_rows: ['single', 'married_joint'],
    }))
    renderPage('/taxes?section=inputs')
    await readyInputs()
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(1))

    fireEvent.change(salary(), { target: { value: '$250,000' } })
    fireEvent.click(saveInputs())
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(2))

    // Married filing jointly is not the year's status: its tables move only its own column.
    fireEvent.click(screen.getByRole('tab', { name: 'Tax tables' }))
    const tabs = within(screen.getByRole('group', { name: 'Tables for status' }))
    fireEvent.click(tabs.getByRole('button', { name: /^Married filing jointly/ }))
    await waitFor(() =>
      expect(tabs.getByRole('button', { name: /^Married filing jointly/ }).getAttribute('aria-pressed')).toBe(
        'true',
      ),
    )
    await waitFor(() => expect(tabs.getByRole('button', { name: /^Single/ }).getAttribute('aria-disabled')).toBeNull())
    fireEvent.change(screen.getByLabelText('Federal bracket 1 rate (%)'), { target: { value: '12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Federal brackets' }))
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(3))
    expect(fetchFilingComparison).toHaveBeenLastCalledWith(2024)
  })

  it('keeps the answer up, dimmed rather than ghosted, while a save’s refetch is in flight', async () => {
    const refetch = deferred<Awaited<ReturnType<typeof fetchFilingComparison>>>()
    vi.mocked(fetchFilingComparison)
      .mockImplementationOnce(async (year: number) => noDateSingle(year))
      .mockImplementationOnce(() => refetch.promise)
    renderPage('/taxes?section=inputs')
    await readyInputs()
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(1))
    fireEvent.change(salary(), { target: { value: '$250,000' } })
    fireEvent.click(saveInputs())
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
    const heading = await filingHeading(2024)
    expect(screen.queryByText('Loading the filing-status comparison…')).toBeNull()
    expect(heading.closest('.loading-dim')?.classList.contains('is-loading')).toBe(true)
    await act(async () => refetch.resolve(noDateSingle(2024)))
    expect((await filingHeading(2024)).closest('.loading-dim')?.classList.contains('is-loading')).toBe(false)
  })

  describe('only the newest comparison request lands', () => {
    type Answer = Awaited<ReturnType<typeof fetchFilingComparison>>
    // Two invented single-year answers that read differently: the older one asks for a marriage
    // date, the newer one knows the year was not married.
    const ASKS_FOR_DATE = /^Married on or before Dec 31, 2024\?/
    const SINGLE_ONLY = 'You weren’t married on Dec 31, 2024, so Single is your only filing status.'
    const dimmed = async () =>
      (await filingHeading(2024)).closest('.loading-dim')?.classList.contains('is-loading')

    async function saveTwice() {
      const first = deferred<Answer>()
      const second = deferred<Answer>()
      vi.mocked(fetchFilingComparison)
        .mockImplementationOnce(async (year: number) => noDateSingle(year))
        .mockImplementationOnce(() => first.promise)
        .mockImplementationOnce(() => second.promise)
      renderPage('/taxes?section=inputs')
      await readyInputs()
      await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(1))
      fireEvent.change(salary(), { target: { value: '$250,000' } })
      fireEvent.click(saveInputs())
      await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(2))
      fireEvent.change(salary(), { target: { value: '$260,000' } })
      fireEvent.click(saveInputs())
      await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(3))
      fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
      return { first, second }
    }

    it('keeps the second save’s answer when the first one’s lands last', async () => {
      const { first, second } = await saveTwice()
      await act(async () => second.resolve(unmarriedByDate(2024)))
      expect(await screen.findByText(SINGLE_ONLY)).toBeTruthy()
      await act(async () => first.resolve(noDateSingle(2024)))
      expect(screen.getByText(SINGLE_ONLY)).toBeTruthy()
      expect(screen.queryByText(ASKS_FOR_DATE)).toBeNull()
      expect(await dimmed()).toBe(false)
    })

    it('keeps the second save’s answer, with no banner, when the first one fails last', async () => {
      const { first, second } = await saveTwice()
      await act(async () => second.resolve(unmarriedByDate(2024)))
      expect(await screen.findByText(SINGLE_ONLY)).toBeTruthy()
      await act(async () => first.reject(new ApiError('comparison unavailable', 503)))
      expect(screen.getByText(SINGLE_ONLY)).toBeTruthy()
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByText(/Couldn't load/)).toBeNull()
    })

    it('stays dimmed while the second save’s request is out, though the first one’s has landed', async () => {
      const { first, second } = await saveTwice()
      expect(await dimmed()).toBe(true)
      await act(async () => first.resolve(noDateSingle(2024)))
      expect(await dimmed()).toBe(true)
      await act(async () => second.resolve(unmarriedByDate(2024)))
      expect(await screen.findByText(SINGLE_ONLY)).toBeTruthy()
      expect(await dimmed()).toBe(false)
    })

    it('asks a save’s refetch under the status as it stands when the save lands', async () => {
      // The list follows the PATCH, so the save's chip-count reload keeps the new status.
      let filed: FilingStatus = 'single'
      vi.mocked(fetchTaxYears).mockImplementation(async () => [year2023, { ...year2024, filing_status: filed }])
      vi.mocked(patchTaxYear).mockImplementation(async (year: number, body: TaxYearUpdate) => {
        filed = body.filing_status
        return { year: { ...year2024, year, filing_status: filed }, batchId: 'batch-status' }
      })
      const save = deferred<TaxInputsOut>()
      vi.mocked(putTaxInputs).mockImplementationOnce(() => save.promise)
      renderPage('/taxes?section=inputs', { withDialogs: true })
      await readyInputs()
      await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(1))
      fireEvent.change(salary(), { target: { value: '$250,000' } })
      fireEvent.click(saveInputs())
      await waitFor(() => expect(putTaxInputs).toHaveBeenCalledTimes(1))

      // The status moves while the save is out: the form's save still holds the page's old handler.
      fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
      const dialog = screen.getByRole('dialog', { name: /^Filing status for 2024/ })
      fireEvent.click(within(dialog).getByRole('radio', { name: /^Married filing separately/ }))
      const confirmChange = () => within(dialog).getByRole('button', { name: 'Change to Married filing separately' })
      await waitFor(() => expect(confirmChange().getAttribute('aria-disabled') === 'true').toBe(false))
      fireEvent.click(confirmChange())
      await waitFor(() => expect(patchTaxYear).toHaveBeenCalledWith(2024, { filing_status: 'married_separate' }))
      await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(2))

      await act(async () => save.resolve(inputsFor(2024)))
      await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(3))
      fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
      expect(await filingHeading(2024)).toBeTruthy()
      expect(screen.queryByText('Loading the filing-status comparison…')).toBeNull()
    })

    it('keeps the new status’ answer when a refetch asked before the change lands after it', async () => {
      const stale = deferred<Answer>()
      vi.mocked(fetchFilingComparison)
        .mockImplementationOnce(async (year: number) => noDateSingle(year))
        .mockImplementationOnce(() => stale.promise)
        .mockImplementation(async (year: number) => unmarriedByDate(year))
      renderPage('/taxes?section=inputs', { withDialogs: true })
      await readyInputs()
      await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(1))
      fireEvent.change(salary(), { target: { value: '$250,000' } })
      fireEvent.click(saveInputs())
      await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(2))

      fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
      const dialog = screen.getByRole('dialog', { name: /^Filing status for 2024/ })
      fireEvent.click(within(dialog).getByRole('radio', { name: /^Married filing separately/ }))
      const confirmChange = () => within(dialog).getByRole('button', { name: 'Change to Married filing separately' })
      await waitFor(() => expect(confirmChange().getAttribute('aria-disabled') === 'true').toBe(false))
      fireEvent.click(confirmChange())
      await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(3))
      fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
      expect(await screen.findByText(SINGLE_ONLY)).toBeTruthy()

      await act(async () => stale.resolve(noDateSingle(2024)))
      expect(screen.getByText(SINGLE_ONLY)).toBeTruthy()
      expect(screen.queryByText('Loading the filing-status comparison…')).toBeNull()
    })
  })

  it('changes the year to the recommended status through the change-logged PATCH', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => separateWins(year))
    renderPage('/taxes?section=filing')

    expect(await screen.findByText('File separately for 2024: $1,250.00 less than filing jointly.')).toBeTruthy()
    const change = screen.getByRole('button', { name: 'Change 2024 to Married filing separately' })
    await waitFor(() => expect(change.getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(change)

    await waitFor(() => expect(patchTaxYear).toHaveBeenCalledWith(2024, { filing_status: 'married_separate' }))
    // The flip re-runs the year's load, and the comparison with it.
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(2))
    expect(toast.success).toHaveBeenCalledWith(
      'Changed 2024 filing status to Married filing separately',
      expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) }),
    )
    // Its Undo restores the status through the list reload, and the comparison follows it.
    const options = toast.success.mock.calls[0][1] as { action: { onAction: () => void } }
    options.action.onAction()
    await waitFor(() => expect(vi.mocked(undoBatch)).toHaveBeenCalledWith('batch-status'))
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(3))
  })

  describe('a status already seen this session', () => {
    // The server's answer follows the year's stored status: the totals of a separate year differ.
    let filed: FilingStatus = 'married_joint'
    beforeEach(() => {
      filed = 'married_joint'
      vi.mocked(fetchTaxYears).mockImplementation(async () => [{ ...year2024, filing_status: filed }])
      vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
      vi.mocked(fetchTaxSummary).mockImplementation(async (year: number) => {
        const summary = summaryFor(year)
        return filed === 'married_separate'
          ? { ...summary, totals: { ...summary.totals, total_tax: '120000.00' } }
          : summary
      })
      vi.mocked(patchTaxYear).mockImplementation(async (year: number, body: TaxYearUpdate) => {
        filed = body.filing_status
        return {
          year: { year, notes: null, input_count: 21, bracket_count: 42, filing_status: filed },
          batchId: 'batch-status',
        }
      })
      vi.mocked(undoBatch).mockImplementation(async () => {
        filed = 'married_joint'
        return {} as Awaited<ReturnType<typeof undoBatch>>
      })
      vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) =>
        filed === 'married_separate' ? jointWins(year, { filing_status: 'married_separate', recommended: 'married_joint' }) : separateWins(year),
      )
    })

    it('comes back on screen after the change’s Undo, though its snapshot already matches', async () => {
      renderPage('/taxes?section=summary')
      expect(await screen.findByText('$123,456.78')).toBeTruthy()

      fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
      const change = await screen.findByRole('button', { name: 'Change 2024 to Married filing separately' })
      await waitFor(() => expect(change.getAttribute('aria-disabled')).toBeNull())
      fireEvent.click(change)
      fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
      expect(await screen.findByText('$120,000.00')).toBeTruthy()

      const options = toast.success.mock.calls[0][1] as { action: { onAction: () => void } }
      options.action.onAction()
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Undone — 2024 is filed Married filing jointly again.'))
      expect(await screen.findByText('$123,456.78')).toBeTruthy()
      expect(screen.queryByText('$120,000.00')).toBeNull()
    })

    it('comes back on screen when the dialog changes the year back to it', async () => {
      vi.mocked(fetchStatusOptions).mockImplementation(async (year: number) => statusOptionsFor(year, filed))
      renderPage('/taxes?section=summary', { withDialogs: true })
      expect(await screen.findByText('$123,456.78')).toBeTruthy()

      const changeTo = async (radio: RegExp, label: string) => {
        fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
        const dialog = screen.getByRole('dialog', { name: /^Filing status for 2024/ })
        fireEvent.click(within(dialog).getByRole('radio', { name: radio }))
        const confirmChange = () => within(dialog).getByRole('button', { name: `Change to ${label}` })
        await waitFor(() => expect(confirmChange().getAttribute('aria-disabled') === 'true').toBe(false))
        fireEvent.click(confirmChange())
      }
      await changeTo(/^Married filing separately/, 'Married filing separately')
      expect(await screen.findByText('$120,000.00')).toBeTruthy()
      await waitFor(() => expect(screen.getByRole('button', { name: 'Change…' }).getAttribute('aria-disabled')).toBeNull())

      await changeTo(/^Married filing jointly/, 'Married filing jointly')
      expect(await screen.findByText('$123,456.78')).toBeTruthy()
      expect(screen.queryByText('$120,000.00')).toBeNull()
    })
  })

  it('hands focus to the scope row’s selected chip after a change from the view, as the Undo does', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => separateWins(year))
    renderPage('/taxes?section=filing')

    expect(await screen.findByText('File separately for 2024: $1,250.00 less than filing jointly.')).toBeTruthy()
    const change = screen.getByRole('button', { name: 'Change 2024 to Married filing separately' })
    await waitFor(() => expect(change.getAttribute('aria-disabled')).toBeNull())
    change.focus()
    fireEvent.click(change)
    await waitFor(() => expect(patchTaxYear).toHaveBeenCalledWith(2024, { filing_status: 'married_separate' }))
    // The button unmounts with the answer it read: focus lands on the year's chip, never the body.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '2024' })))
  })

  it('shows the ghost, never the old answer, while a status change reloads the comparison', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
    const after = deferred<Awaited<ReturnType<typeof fetchFilingComparison>>>()
    vi.mocked(fetchFilingComparison)
      .mockImplementationOnce(async (year: number) => separateWins(year))
      .mockImplementationOnce(() => after.promise)
    renderPage('/taxes?section=filing')
    expect(await screen.findByText('File separately for 2024: $1,250.00 less than filing jointly.')).toBeTruthy()
    const change = screen.getByRole('button', { name: 'Change 2024 to Married filing separately' })
    await waitFor(() => expect(change.getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(change)
    expect(await screen.findByText('Loading the filing-status comparison…')).toBeTruthy()
    expect(screen.queryByText('File separately for 2024: $1,250.00 less than filing jointly.')).toBeNull()
    await act(async () => after.resolve(separateWins(2024)))
  })

  it('keeps the comparison and lets go of the button when the change fails', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => separateWins(year))
    vi.mocked(patchTaxYear).mockRejectedValueOnce(new Error('offline'))
    renderPage('/taxes?section=filing')
    expect(await screen.findByText('File separately for 2024: $1,250.00 less than filing jointly.')).toBeTruthy()
    const change = screen.getByRole('button', { name: 'Change 2024 to Married filing separately' })
    await waitFor(() => expect(change.getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(change)
    expect((await screen.findByRole('alert')).textContent).toContain('Failed to set the filing status for 2024')
    await waitFor(() => expect(change.getAttribute('aria-busy')).toBeNull())
    expect(screen.getByText('File separately for 2024: $1,250.00 less than filing jointly.')).toBeTruthy()
    expect(fetchFilingComparison).toHaveBeenCalledTimes(1)
  })

  it('banners a failed comparison with its own Retry, and leaves the year alone', async () => {
    vi.mocked(fetchFilingComparison).mockRejectedValueOnce(new Error('comparison unavailable'))
    renderPage('/taxes?section=filing')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain("Couldn't load the 2024 filing-status comparison — comparison unavailable")
    // The year itself loaded: the Summary has its totals, and the comparison's banner stays on its own view.
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    expect(await screen.findByText('Totals — 2024')).toBeTruthy()
    expect(screen.queryAllByRole('alert').map((a) => a.textContent).join(' ')).not.toContain('filing-status comparison')
    fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Retry the filing-status comparison' }))
    expect(await filingHeading(2024)).toBeTruthy()
    expect(fetchFilingComparison).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('opens Tax tables from a column’s door, keeping the year in the address', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => missingFigures(year))
    renderPage('/taxes?year=2024&section=filing')

    fireEvent.click(await screen.findByRole('button', { name: 'Open Married filing separately tables' }))
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Tax tables' }).getAttribute('aria-selected')).toBe('true'),
    )
    expect(searchOf().get('section')).toBe('tables')
    expect(searchOf().get('year')).toBe('2024')
  })

  it('names the primary’s return generically on a year with no roster', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_separate' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => ({
      ...marriedNoRosterFor(year),
      filing_status: 'married_separate',
    }))
    renderPage('/taxes?section=summary')
    await screen.findByText('Totals — 2024')
    expect(document.querySelector('.filing-status-caveat')?.textContent).toBe(
      'California is a community-property state; a true separate return splits community income 50/50 (Form 8958), which this calculator does not model. Summary shows the primary’s separate return; Filing status compares both returns.',
    )
  })
})

describe('TaxesPage — a status’ tables, asked for by address (2026-12-07 filing-status spec §12.1, §13)', () => {
  const searchOf = () =>
    new URLSearchParams(screen.getByTestId('location').textContent?.split('?')[1] ?? '')
  // A married year with tables for all three statuses, each answered under the status asked.
  const marriedBrackets = (year: number, status: FilingStatus): TaxBracketsOut => ({
    ...bracketsFor(year),
    filing_status: status,
    statuses_with_rows: ['single', 'married_joint', 'married_separate'],
    married_at_year_end: true,
  })
  function marriedYear() {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
    vi.mocked(fetchTaxBrackets).mockImplementation(async (year, status) => marriedBrackets(year, status))
    vi.mocked(putTaxBrackets).mockImplementation(async (year, body) => marriedBrackets(year, body.filing_status))
  }
  const statusTab = (label: string) =>
    within(screen.getByRole('group', { name: 'Tables for status' })).getByRole('button', {
      name: new RegExp(`^${label}`),
    })
  const pressed = (label: string) => statusTab(label).getAttribute('aria-pressed')
  // A tab load holds the editor's single flight: wait it out before pressing anything else.
  const tabsIdle = () =>
    waitFor(() => expect(statusTab('Single').getAttribute('aria-disabled')).toBeNull())

  it('opens the asked tab on arrival, and consumes the ask from the address', async () => {
    marriedYear()
    renderPage('/taxes?section=tables&status=married_separate')

    await waitFor(() => expect(pressed('Married filing separately')).toBe('true'))
    expect(pressed('Married filing jointly')).toBe('false')
    expect(fetchTaxBrackets).toHaveBeenCalledWith(2024, 'married_separate')
    expect(searchOf().get('status')).toBeNull()
    expect(searchOf().get('section')).toBe('tables')
    expect(navType()).toBe('REPLACE')
  })

  it('strips a status it does not know, and stays on the year’s own tab', async () => {
    marriedYear()
    renderPage('/taxes?section=tables&status=head_of_household')

    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    expect(searchOf().get('status')).toBeNull()
    expect(vi.mocked(fetchTaxBrackets).mock.calls.every(([, status]) => status === 'married_joint')).toBe(true)
  })

  it('honours a later ask over an editor already mounted, even for a tab it has since left', async () => {
    marriedYear()
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => missingFigures(year))
    renderPage('/taxes?section=filing')

    fireEvent.click(await screen.findByRole('button', { name: 'Open Married filing separately tables' }))
    await waitFor(() => expect(pressed('Married filing separately')).toBe('true'))
    await tabsIdle()

    fireEvent.click(statusTab('Married filing jointly'))
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()

    // A visit without an ask leaves the editor on the tab it was on…
    fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Tax tables' }))
    expect(pressed('Married filing jointly')).toBe('true')

    // …and the door asks again.
    fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open Married filing separately tables' }))
    await waitFor(() => expect(pressed('Married filing separately')).toBe('true'))
  })

  it('never remounts the editor over unsaved work', async () => {
    marriedYear()
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => missingFigures(year))
    renderPage('/taxes?section=tables')

    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    fireEvent.change(screen.getByLabelText('Federal bracket 1 rate (%)'), { target: { value: '12' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open Married filing separately tables' }))

    // Consumed, not honoured: the typed rate is still on the year's own tab.
    await waitFor(() => expect(searchOf().get('status')).toBeNull())
    expect(searchOf().get('section')).toBe('tables')
    expect(pressed('Married filing jointly')).toBe('true')
    expect(fetchTaxBrackets).not.toHaveBeenCalledWith(2024, 'married_separate')
    expect((screen.getByLabelText('Federal bracket 1 rate (%)') as HTMLInputElement).value).toMatch(/^12/)
  })

  it('never remounts the editor over typed deductions & credits, which keep no draft', async () => {
    marriedYear()
    const figures: StatusFigure[] = [
      { key: 'standard_deduction', label: 'Standard deduction', value: null, last_year: null },
      { key: 'state_standard_deduction', label: 'State standard deduction', value: null, last_year: null },
      { key: 'state_exemption_credits', label: 'State exemption credits', value: null, last_year: null },
    ]
    vi.mocked(fetchTaxBrackets).mockImplementation(async (year, status) => ({ ...marriedBrackets(year, status), figures }))
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => missingFigures(year))
    renderPage('/taxes?section=tables')
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()
    fireEvent.change(screen.getByLabelText('Standard deduction'), { target: { value: '30000' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open Married filing separately tables' }))
    await waitFor(() => expect(searchOf().get('status')).toBeNull())
    expect(pressed('Married filing jointly')).toBe('true')
    expect(fetchTaxBrackets).not.toHaveBeenCalledWith(2024, 'married_separate')
    expect((screen.getByLabelText('Standard deduction') as HTMLInputElement).value).toMatch(/30,?000/)
  })

  // A door refused over unsaved tables says why, in one muted line above the editor.
  const refusedLine = (label: string) =>
    `Tax tables has unsaved changes — save or discard them, then open the ${label} tab.`
  const rateOne = () => screen.getByLabelText('Federal bracket 1 rate (%)') as HTMLInputElement
  // Types over the year's own tab, then follows the comparison's door to the separate tables.
  async function refuseSeparateDoor() {
    fireEvent.change(rateOne(), { target: { value: '12' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open Married filing separately tables' }))
    await waitFor(() => expect(searchOf().get('status')).toBeNull())
    expect(screen.getByRole('tab', { name: 'Tax tables' }).getAttribute('aria-selected')).toBe('true')
  }
  const emptyTables = { federal: [], state: [], medicare: [], social_security: [], disability: [], capital_gains: [] }

  it('says why a door refused over unsaved tables left the editor where it was, until they are saved', async () => {
    marriedYear()
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => missingFigures(year))
    renderPage('/taxes?section=tables')
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()
    expect(screen.queryByText(/^Tax tables has unsaved changes/)).toBeNull()

    await refuseSeparateDoor()
    const line = screen.getByText(refusedLine('Married filing separately'))
    expect(line.getAttribute('role')).toBe('status')
    expect(line.className).toBe('drill-hint')
    // Above the editor, which stayed on the tab holding the typed rate.
    const editor = screen.getByRole('group', { name: 'Tables for status' })
    expect(line.compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(pressed('Married filing jointly')).toBe('true')
    expect(rateOne().value).toMatch(/^12/)

    // Saved: the line has said its piece, and the next keystroke does not bring it back.
    fireEvent.click(screen.getByRole('button', { name: 'Save Federal brackets' }))
    await waitFor(() => expect(screen.queryByText(refusedLine('Married filing separately'))).toBeNull())
    fireEvent.change(rateOne(), { target: { value: '13' } })
    expect(screen.queryByText(/^Tax tables has unsaved changes/)).toBeNull()
  })

  it('drops the line when a later door asks for the tab on screen, the typing kept', async () => {
    marriedYear()
    withDeductionsPointer()
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => missingFigures(year))
    renderPage('/taxes?section=tables')
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()
    await refuseSeparateDoor()
    expect(screen.getByText(refusedLine('Married filing separately'))).toBeTruthy()

    // The Inputs pointer asks for the year's own tab — the one on screen, so the page answers it.
    await followPointer()
    expect(screen.queryByText(/^Tax tables has unsaved changes/)).toBeNull()
    expect(pressed('Married filing jointly')).toBe('true')
    expect(rateOne().value).toMatch(/^12/)
  })

  it('drops the line once its tab is on screen, though a restored draft keeps the tables unsaved', async () => {
    marriedYear()
    vi.mocked(fetchTaxBrackets).mockImplementation(async (year, status) =>
      status === 'married_separate'
        ? { ...marriedBrackets(year, status), statuses_with_rows: ['single', 'married_joint'], jurisdictions: emptyTables }
        : marriedBrackets(year, status),
    )
    sessionStorage.setItem(
      'finance-tax-brackets-draft:2024:married_separate',
      JSON.stringify({ loaded: emptyTables, edited: { ...emptyTables, federal: [{ rate: '12', threshold: '0.00' }] } }),
    )
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => missingFigures(year))
    renderPage('/taxes?section=tables')
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()
    await refuseSeparateDoor()
    expect(screen.getByText(refusedLine('Married filing separately'))).toBeTruthy()

    // Pressed by hand: the typed rate is discarded (the confirm says yes) and the asked tab opens
    // on the draft it was left with — unsaved still, but there is no tab left to open.
    fireEvent.click(statusTab('Married filing separately'))
    await waitFor(() => expect(pressed('Married filing separately')).toBe('true'))
    await tabsIdle()
    expect(screen.getByText(/^Restored unsaved tax tables for 2024/)).toBeTruthy()
    expect(screen.queryByText(/^Tax tables has unsaved changes/)).toBeNull()
  })

  it('drops the line on a year switch, before the next year lands', async () => {
    marriedYear()
    vi.mocked(fetchTaxYears).mockResolvedValue([
      { ...year2023, filing_status: 'married_joint' },
      { ...year2024, filing_status: 'married_joint' },
    ])
    const brackets2023 = deferred<TaxBracketsOut>()
    vi.mocked(fetchTaxBrackets).mockImplementation(async (year, status) =>
      year === 2023 ? brackets2023.promise : marriedBrackets(year, status),
    )
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => missingFigures(year))
    renderPage('/taxes?section=tables')
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()
    await refuseSeparateDoor()
    expect(screen.getByText(refusedLine('Married filing separately'))).toBeTruthy()

    // The confirm says yes; 2024's editor stays up, dimmed, until 2023's tables land.
    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    await waitFor(() => expect(fetchTaxBrackets).toHaveBeenCalledWith(2023, 'married_joint'))
    expect(screen.getByRole('heading', { name: /^Bracket tables — 2024/ })).toBeTruthy()
    expect(screen.queryByText(/^Tax tables has unsaved changes/)).toBeNull()

    await act(async () => brackets2023.resolve(marriedBrackets(2023, 'married_joint')))
    expect(await screen.findByRole('heading', { name: /^Bracket tables — 2023/ })).toBeTruthy()
    expect(screen.queryByText(/^Tax tables has unsaved changes/)).toBeNull()
  })

  it('notes a cheaper status on the Summary, and its door opens the comparison', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => separateWins(year))
    renderPage('/taxes?section=summary')

    const note = await screen.findByText(
      'Married filing separately would cost $1,250.00 less than Married filing jointly for 2024.',
    )
    fireEvent.click(within(note).getByRole('button', { name: 'Compare filing statuses for 2024' }))
    expect(await screen.findByRole('heading', { name: /^Filing status — 2024/ })).toBeTruthy()
    expect(searchOf().get('section')).toBe('filing')
    expect(navType()).toBe('PUSH')
  })

  it('shows no note when the year is already on its cheapest status', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => jointWins(year))
    renderPage('/taxes?section=filing')

    // The comparison has landed before the Summary is read.
    expect(await screen.findByText('File jointly for 2024: $1,250.00 less than filing separately.')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    await screen.findByText('Totals — 2024')
    expect(screen.queryByText(/would cost/)).toBeNull()
  })

  it('never shows the note’s amount stale: dimmed while a save’s refetch is out, gone when it fails until a fresh answer lands', async () => {
    marriedYear()
    const refetch = deferred<Awaited<ReturnType<typeof fetchFilingComparison>>>()
    const firstRetry = deferred<Awaited<ReturnType<typeof fetchFilingComparison>>>()
    const secondRetry = deferred<Awaited<ReturnType<typeof fetchFilingComparison>>>()
    // The Retry's answer: filing separately now saves more.
    const retried = separateWins(2024)
    retried.scenarios = retried.scenarios.map((s) => (s.is_current ? { ...s, difference: '2000.00' } : s))
    vi.mocked(fetchFilingComparison)
      .mockImplementationOnce(async (year: number) => separateWins(year))
      .mockImplementationOnce(() => refetch.promise)
      .mockImplementationOnce(() => firstRetry.promise)
      .mockImplementationOnce(() => secondRetry.promise)
    renderPage('/taxes?section=tables')
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(1))
    fireEvent.change(screen.getByLabelText('Federal bracket 1 rate (%)'), { target: { value: '12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Federal brackets' }))
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(2))

    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    const note = () => document.querySelector('.tax-filing-note')
    expect(note()?.textContent).toContain(
      'Married filing separately would cost $1,250.00 less than Married filing jointly for 2024.',
    )
    expect(note()?.classList.contains('is-loading')).toBe(true)
    expect(note()?.getAttribute('aria-busy')).toBe('true')

    // The refetch failed: the amount on screen may be the one the save just moved.
    await act(async () => refetch.reject(new ApiError('comparison unavailable', 503)))
    expect(note()).toBeNull()

    // The banner's Retry clears the banner, not the doubt: while it is out the answer still up is
    // the one that failed to refresh, so the note stays gone — and stays gone when it fails again.
    const retry = async (calls: number) => {
      fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
      fireEvent.click(
        within(await screen.findByRole('alert')).getByRole('button', { name: 'Retry the filing-status comparison' }),
      )
      await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(calls))
      fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    }
    await retry(3)
    expect(note()).toBeNull()
    await act(async () => firstRetry.reject(new ApiError('comparison unavailable', 503)))
    expect(note()).toBeNull()
    await retry(4)
    expect(note()).toBeNull()

    // A fresh answer lands: its amount, undimmed.
    await act(async () => secondRetry.resolve(retried))
    await waitFor(() =>
      expect(note()?.textContent).toContain(
        'Married filing separately would cost $2,000.00 less than Married filing jointly for 2024.',
      ),
    )
    expect(note()?.classList.contains('is-loading')).toBe(false)
    expect(note()?.getAttribute('aria-busy')).toBeNull()
  })

  it('brings the note back when a fresh answer confirms the very amount that failed to refresh', async () => {
    marriedYear()
    const refetch = deferred<Awaited<ReturnType<typeof fetchFilingComparison>>>()
    vi.mocked(fetchFilingComparison)
      .mockImplementationOnce(async (year: number) => separateWins(year))
      .mockImplementationOnce(() => refetch.promise)
      .mockImplementationOnce(async (year: number) => separateWins(year))
    renderPage('/taxes?section=tables')
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(1))
    fireEvent.change(screen.getByLabelText('Federal bracket 1 rate (%)'), { target: { value: '12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Federal brackets' }))
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(2))
    await act(async () => refetch.reject(new ApiError('comparison unavailable', 503)))

    // The Retry's answer is the one already up, to the byte: still a fresh answer, so the mark goes.
    fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
    fireEvent.click(
      within(await screen.findByRole('alert')).getByRole('button', { name: 'Retry the filing-status comparison' }),
    )
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(3))
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    const note = () => document.querySelector('.tax-filing-note')
    await waitFor(() =>
      expect(note()?.textContent).toContain(
        'Married filing separately would cost $1,250.00 less than Married filing jointly for 2024.',
      ),
    )
    expect(note()?.classList.contains('is-loading')).toBe(false)
  })

  it('dims an answer that failed to refresh when a year round trip brings it back without its banner', async () => {
    twoMarriedYears()
    // The real client drops every taxes snapshot once a write returns; this mocked one must too,
    // or the way back to 2024 would paint the pre-save answer from its snapshot.
    vi.mocked(putTaxBrackets).mockImplementation(async (year, body) => {
      invalidateForMutation(`/taxes/years/${year}/brackets`)
      return marriedBrackets(year, body.filing_status)
    })
    const refetch = deferred<Awaited<ReturnType<typeof fetchFilingComparison>>>()
    const away = deferred<Awaited<ReturnType<typeof fetchFilingComparison>>>()
    const back = deferred<Awaited<ReturnType<typeof fetchFilingComparison>>>()
    vi.mocked(fetchFilingComparison)
      .mockImplementationOnce(async (year: number) => separateWins(year))
      .mockImplementationOnce(() => refetch.promise)
      .mockImplementationOnce(() => away.promise)
      .mockImplementationOnce(() => back.promise)
    renderPage('/taxes?section=tables')
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(1))
    fireEvent.change(screen.getByLabelText('Federal bracket 1 rate (%)'), { target: { value: '12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Federal brackets' }))
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(2))
    await act(async () => refetch.reject(new ApiError('comparison unavailable', 503)))
    fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    const heading = () => screen.getByRole('heading', { name: /^Filing status — 2024/ })
    // Under its banner the answer is not being asked again, so nothing dims: the banner says it all.
    expect(heading().closest('.loading-dim')?.classList.contains('is-loading')).toBe(false)

    // To 2023 and back before either year's comparison returns: each year door clears the banner,
    // and the answer that failed to refresh is the one up again — dimmed while its reload is out,
    // and its Change button quiet.
    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(3))
    fireEvent.click(screen.getByRole('button', { name: '2024' }))
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(4))
    await waitFor(() => expect(heading()).toBeTruthy())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(heading().closest('.loading-dim')?.classList.contains('is-loading')).toBe(true)
    const change = () => screen.getByRole('button', { name: 'Change 2024 to Married filing separately' })
    expect(change().getAttribute('aria-disabled')).toBe('true')

    // The reload lands: a fresh answer, undimmed. (2023's, superseded, lands on nobody.)
    await act(async () => back.resolve(separateWins(2024)))
    await waitFor(() => expect(heading().closest('.loading-dim')?.classList.contains('is-loading')).toBe(false))
    expect(change().getAttribute('aria-disabled')).toBeNull()
    await act(async () => away.resolve(separateWins(2023)))
    expect(heading()).toBeTruthy()
  })

  it('opens the year’s own status tab from the missing-deduction alert, whichever tab was open', async () => {
    marriedYear()
    const sparse = summaryFor(2024)
    sparse.warnings = [DEDUCTION_WARNING]
    vi.mocked(fetchTaxSummary).mockResolvedValue(sparse)
    renderPage('/taxes?section=tables')

    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()
    fireEvent.click(statusTab('Married filing separately'))
    await waitFor(() => expect(pressed('Married filing separately')).toBe('true'))
    await tabsIdle()

    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    const alert = await screen.findByRole('alert')
    fireEvent.click(within(alert).getByRole('button', { name: 'Set the standard deduction in Tax tables' }))
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Tax tables' }).getAttribute('aria-selected')).toBe('true'),
    )
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    expect(statusTab('Married filing jointly').textContent).toContain('(this year’s status)')
    expect(pressed('Married filing separately')).toBe('false')
    expect(searchOf().get('status')).toBeNull()
  })

  it('drops the ask when the year’s status changes, and opens the new status’ own tab', async () => {
    marriedYear()
    vi.mocked(fetchStatusOptions).mockImplementation(async (year: number) => statusOptionsFor(year, 'married_joint'))
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => missingFigures(year))
    renderPage('/taxes?section=filing', { withDialogs: true })

    fireEvent.click(await screen.findByRole('button', { name: 'Open Married filing separately tables' }))
    await waitFor(() => expect(pressed('Married filing separately')).toBe('true'))
    await tabsIdle()

    fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
    const dialog = screen.getByRole('dialog', { name: /^Filing status for 2024/ })
    fireEvent.click(within(dialog).getByRole('radio', { name: /^Single/ }))
    const confirmChange = () => within(dialog).getByRole('button', { name: 'Change to Single' })
    await waitFor(() => expect(confirmChange().getAttribute('aria-disabled') === 'true').toBe(false))
    fireEvent.click(confirmChange())

    await waitFor(() => expect(fetchTaxBrackets).toHaveBeenLastCalledWith(2024, 'single'))
    await waitFor(() => expect(pressed('Single')).toBe('true'))
    // An editor remounted with the ask still alive shows Single only until the asked tab's load
    // lands: the verdict is read once the tabs are idle.
    await tabsIdle()
    expect(pressed('Single')).toBe('true')
    expect(pressed('Married filing separately')).toBe('false')
  })

  it('drops the ask on a year switch: the new year opens on its own tab', async () => {
    marriedYear()
    vi.mocked(fetchTaxYears).mockResolvedValue([
      { ...year2023, filing_status: 'married_joint' },
      { ...year2024, filing_status: 'married_joint' },
    ])
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => missingFigures(year))
    renderPage('/taxes?section=filing')

    fireEvent.click(await screen.findByRole('button', { name: 'Open Married filing separately tables' }))
    await waitFor(() => expect(pressed('Married filing separately')).toBe('true'))
    await tabsIdle()

    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    expect(await screen.findByRole('heading', { name: /^Bracket tables — 2023/ })).toBeTruthy()
    await tabsIdle()
    expect(pressed('Married filing jointly')).toBe('true')
    expect(pressed('Married filing separately')).toBe('false')
    expect(fetchTaxBrackets).not.toHaveBeenCalledWith(2023, 'married_separate')
  })

  it('drops an ask that arrives off the Tax tables view: the editor opens on the year’s own tab', async () => {
    marriedYear()
    renderPage('/taxes?section=summary&status=married_separate')
    await screen.findByText('Totals — 2024')
    await waitFor(() => expect(searchOf().get('status')).toBeNull())

    fireEvent.click(screen.getByRole('tab', { name: 'Tax tables' }))
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()
    expect(pressed('Married filing jointly')).toBe('true')
    expect(pressed('Married filing separately')).toBe('false')
    expect(fetchTaxBrackets).not.toHaveBeenCalledWith(2024, 'married_separate')
  })

  it('drops the ask when a status Undo moves the tables, which no year door does', async () => {
    marriedYear()
    vi.mocked(fetchStatusOptions).mockImplementation(async (year: number) => statusOptionsFor(year, 'married_joint'))
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => missingFigures(year))
    renderPage('/taxes?section=tables', { withDialogs: true })
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()

    // Filed Single for now; the change's toast carries the Undo that files the year jointly again.
    fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
    const dialog = screen.getByRole('dialog', { name: /^Filing status for 2024/ })
    fireEvent.click(within(dialog).getByRole('radio', { name: /^Single/ }))
    const confirmChange = () => within(dialog).getByRole('button', { name: 'Change to Single' })
    await waitFor(() => expect(confirmChange().getAttribute('aria-disabled') === 'true').toBe(false))
    fireEvent.click(confirmChange())
    // The Single payload has landed: the editor stands on the year's new own tab.
    await waitFor(() => expect(pressed('Single')).toBe('true'))
    await tabsIdle()

    // The ask is made over the Single tables…
    fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open Married filing separately tables' }))
    await waitFor(() => expect(pressed('Married filing separately')).toBe('true'))
    await tabsIdle()
    const separateLoads = () =>
      vi.mocked(fetchTaxBrackets).mock.calls.filter(([, status]) => status === 'married_separate').length
    const asked = separateLoads()

    // …and the Undo's list reload carries the year back to jointly: no year door, no enterYear.
    const change = toast.success.mock.calls.find(([message]) => message === 'Changed 2024 filing status to Single')
    const options = change?.[1] as { action: { onAction: () => void } }
    options.action.onAction()
    await waitFor(() => expect(statusTab('Married filing jointly').textContent).toContain('(this year’s status)'))
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()
    expect(pressed('Married filing jointly')).toBe('true')
    expect(pressed('Married filing separately')).toBe('false')
    expect(separateLoads()).toBe(asked)
  })

  it('serves the Inputs view’s pointer: the year’s own tab, even after another was open', async () => {
    marriedYear()
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => {
      const inputs = marriedInputsFor(year)
      // The pointer sits under the Deductions heading, which shows even with no rows left in it.
      return { ...inputs, sections: [...inputs.sections, { section: 'deductions', items: [] }] }
    })
    renderPage('/taxes?section=tables')

    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()
    fireEvent.click(statusTab('Married filing separately'))
    await waitFor(() => expect(pressed('Married filing separately')).toBe('true'))
    await tabsIdle()

    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    fireEvent.click(await screen.findByRole('link', { name: 'Tax tables' }))
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    expect(pressed('Married filing separately')).toBe('false')
    expect(searchOf().get('status')).toBeNull()
  })

  // The Inputs view's pointer asks for the year's own tab; the pointer sits under the Deductions
  // heading, which shows even with no rows left in it.
  function withDeductionsPointer() {
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => {
      const inputs = marriedInputsFor(year)
      return { ...inputs, sections: [...inputs.sections, { section: 'deductions', items: [] }] }
    })
  }
  async function followPointer() {
    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    fireEvent.click(await screen.findByRole('link', { name: 'Tax tables' }))
    await waitFor(() => expect(searchOf().get('status')).toBeNull())
    expect(screen.getByRole('tab', { name: 'Tax tables' }).getAttribute('aria-selected')).toBe('true')
  }

  // The year's own tab is empty, so it offers the clone; the clone fills it and flags a table.
  function emptyJointTab() {
    marriedYear()
    withDeductionsPointer()
    vi.mocked(fetchTaxBrackets).mockImplementation(async (year, status) =>
      status === 'married_joint'
        ? {
            ...marriedBrackets(year, status),
            statuses_with_rows: ['single', 'married_separate'],
            jurisdictions: { federal: [], state: [], medicare: [], social_security: [], disability: [], capital_gains: [] },
          }
        : marriedBrackets(year, status),
    )
  }
  const jointClone = (year: number): TaxBracketsCloneOut => ({
    ...marriedBrackets(year, 'married_joint'),
    review_flags: { verbatim_ok: [], review: ['federal'] },
  })

  it('leaves the editor alone when the ask is for the tab on screen: a clone’s review notes stay', async () => {
    emptyJointTab()
    vi.mocked(cloneBrackets).mockImplementation(async (year: number) => jointClone(year))
    renderPage('/taxes?section=tables')
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()
    fireEvent.click(screen.getByRole('button', { name: 'Clone from 2024 single tables' }))
    expect(await screen.findByText('review thresholds')).toBeTruthy()
    await tabsIdle()
    const loads = vi.mocked(fetchTaxBrackets).mock.calls.length

    await followPointer()
    expect(pressed('Married filing jointly')).toBe('true')
    expect(screen.getByText('review thresholds')).toBeTruthy()
    expect(fetchTaxBrackets).toHaveBeenCalledTimes(loads)
  })

  it('leaves the editor alone when the ask is for the tab a clone is still filling', async () => {
    emptyJointTab()
    const cloned = deferred<TaxBracketsCloneOut>()
    vi.mocked(cloneBrackets).mockImplementation(() => cloned.promise)
    renderPage('/taxes?section=tables')
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()
    fireEvent.click(screen.getByRole('button', { name: 'Clone from 2024 single tables' }))

    await followPointer()
    await act(async () => cloned.resolve(jointClone(2024)))
    expect(await screen.findByText('review thresholds')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Clone from 2024 single tables' })).toBeNull()
    expect(fetchTaxBrackets).not.toHaveBeenCalledWith(2024, 'married_separate')
  })

  it('still moves an editor the user pressed onto another tab — landed, or still loading', async () => {
    marriedYear()
    withDeductionsPointer()
    renderPage('/taxes?section=tables')
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()

    fireEvent.click(statusTab('Married filing separately'))
    await waitFor(() => expect(pressed('Married filing separately')).toBe('true'))
    await tabsIdle()
    await followPointer()
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    expect(pressed('Married filing separately')).toBe('false')

    // A press still loading shows nothing yet: the tab it leaves is not the tab on screen.
    const held = deferred<TaxBracketsOut>()
    vi.mocked(fetchTaxBrackets).mockImplementation((year, status) =>
      status === 'married_separate' ? held.promise : Promise.resolve(marriedBrackets(year, status)),
    )
    await tabsIdle()
    fireEvent.click(statusTab('Married filing separately'))
    await waitFor(() => expect(statusTab('Single').getAttribute('aria-disabled')).toBe('true'))
    await followPointer()
    await tabsIdle()
    expect(pressed('Married filing jointly')).toBe('true')
    await act(async () => held.resolve(marriedBrackets(2024, 'married_separate')))
    expect(pressed('Married filing jointly')).toBe('true')
    expect(pressed('Married filing separately')).toBe('false')
  })

  // Two married years, so the separate tab exists in both and a surviving ask would open it.
  function twoMarriedYears() {
    marriedYear()
    vi.mocked(fetchTaxYears).mockResolvedValue([
      { ...year2023, filing_status: 'married_joint' },
      { ...year2024, filing_status: 'married_joint' },
    ])
  }

  it('drops a cold arrival’s ask when its year fails to load: the next year opens on its own tab', async () => {
    twoMarriedYears()
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => {
      if (year === 2024) throw new ApiError('tax year unavailable', 503)
      return marriedInputsFor(year)
    })
    renderPage('/taxes?section=tables&status=married_separate')
    expect((await screen.findByRole('alert')).textContent).toContain("Couldn't load tax year 2024")
    expect(searchOf().get('status')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    expect(await screen.findByRole('heading', { name: /^Bracket tables — 2023/ })).toBeTruthy()
    await tabsIdle()
    expect(pressed('Married filing jointly')).toBe('true')
    expect(pressed('Married filing separately')).toBe('false')
    expect(fetchTaxBrackets).not.toHaveBeenCalledWith(2023, 'married_separate')
  })

  it('drops a cold arrival’s ask when the year is switched before its payload lands', async () => {
    twoMarriedYears()
    const first = deferred<TaxInputsOut>()
    vi.mocked(fetchTaxInputs).mockImplementation((year: number) =>
      year === 2024 ? first.promise : Promise.resolve(marriedInputsFor(year)),
    )
    renderPage('/taxes?section=tables&status=married_separate')
    await waitFor(() => expect(searchOf().get('status')).toBeNull())

    fireEvent.click(await screen.findByRole('button', { name: '2023' }))
    expect(await screen.findByRole('heading', { name: /^Bracket tables — 2023/ })).toBeTruthy()
    await tabsIdle()
    expect(pressed('Married filing jointly')).toBe('true')
    expect(pressed('Married filing separately')).toBe('false')
    expect(fetchTaxBrackets).not.toHaveBeenCalledWith(2023, 'married_separate')
    // The superseded load lands on nobody.
    await act(async () => first.resolve(marriedInputsFor(2024)))
    expect(screen.getByRole('heading', { name: /^Bracket tables — 2023/ })).toBeTruthy()
  })

  it('drops a cold arrival’s ask when its first load fails, before a revalidated list reloads the year', async () => {
    marriedYear()
    // An earlier visit's list, seeded, and no detail snapshot: the arrival waits on its first load.
    setSnapshot('taxes:years', [{ ...year2024, filing_status: 'married_joint', input_count: 1 }])
    const list = deferred<TaxYearOut[]>()
    vi.mocked(fetchTaxYears).mockImplementationOnce(() => list.promise)
    vi.mocked(fetchTaxInputs).mockRejectedValueOnce(new ApiError('inputs unavailable', 503))
    renderPage('/taxes?section=tables&status=married_separate')
    await screen.findByText(/load tax year 2024/)
    // The list differs from the seed, so loadYears re-selects the year: a reload outside enterYear.
    await act(async () => list.resolve([{ ...year2024, filing_status: 'married_joint' }]))
    await waitFor(() => expect(screen.getByRole('group', { name: 'Tables for status' })).toBeTruthy())
    await tabsIdle()
    expect(pressed('Married filing jointly')).toBe('true')
    expect(vi.mocked(fetchTaxBrackets).mock.calls.some(([, status]) => status === 'married_separate')).toBe(false)
  })

  it('drops an ask without remounting the editor over the year it leaves', async () => {
    twoMarriedYears()
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => missingFigures(year))
    renderPage('/taxes?section=filing')
    fireEvent.click(await screen.findByRole('button', { name: 'Open Married filing separately tables' }))
    await waitFor(() => expect(pressed('Married filing separately')).toBe('true'))
    await tabsIdle()

    const next = deferred<TaxInputsOut>()
    vi.mocked(fetchTaxInputs).mockImplementation((year: number) =>
      year === 2023 ? next.promise : Promise.resolve(marriedInputsFor(year)),
    )
    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    // 2023 is on its way: the 2024 editor stays exactly as it was, dimmed under the load.
    expect(screen.getByRole('heading', { name: /^Bracket tables — 2024/ })).toBeTruthy()
    expect(pressed('Married filing separately')).toBe('true')
    expect(statusTab('Single').getAttribute('aria-disabled')).toBeNull()

    await act(async () => next.resolve(marriedInputsFor(2023)))
    expect(await screen.findByRole('heading', { name: /^Bracket tables — 2023/ })).toBeTruthy()
    await tabsIdle()
    expect(pressed('Married filing jointly')).toBe('true')
    expect(pressed('Married filing separately')).toBe('false')
  })
})

// 2026-12-16 secondary tabs spec §5: the Inputs tab says how many inputs differ, from the very
// count the shell's sidebar mark shows (NavTaskCountsContext) — never a request of the page's own.
describe('TaxesPage — the Inputs tab’s badge (2026-12-16 secondary tabs §5)', () => {
  const year = currentYear()
  const row = (y: number): TaxYearOut => ({ year: y, notes: null, input_count: 21, bracket_count: 42, filing_status: 'single' })
  const counts = (taxInputsDiffer: number | null) => ({ monthsToReview: null, taxInputsDiffer, connectionsNeedYou: null })
  const renderWithCounts = (entry: string, taxInputsDiffer: number | null) => render(
    <MemoryRouter initialEntries={[entry]}>
      <ConfirmProvider>
        <NavTaskCountsContext value={counts(taxInputsDiffer)}><TaxesPage /></NavTaskCountsContext>
      </ConfirmProvider>
    </MemoryRouter>,
  )
  const badge = () => document.querySelector('.local-section-badge')
  beforeEach(() => {
    vi.mocked(fetchTaxYears).mockResolvedValue([row(year - 1), row(year)])
  })

  it('shows "N differ" on Inputs for the current year, heard as the tab’s description', async () => {
    const view = renderWithCounts(`/taxes?section=summary&year=${year}`, 3)
    const tab = await screen.findByRole('tab', { name: 'Inputs', description: '3 inputs differ from your records' })
    expect(tab.querySelector('.local-section-badge')?.textContent).toBe('3 differ')
    expect(tab.querySelector('.local-section-badge')?.getAttribute('data-tone')).toBe('warn')
    // The shell's count moves, and the badge follows it.
    view.rerender(
      <MemoryRouter initialEntries={[`/taxes?section=summary&year=${year}`]}>
        <ConfirmProvider>
          <NavTaskCountsContext value={counts(1)}><TaxesPage /></NavTaskCountsContext>
        </ConfirmProvider>
      </MemoryRouter>,
    )
    expect(screen.getByRole('tab', { name: 'Inputs', description: '1 input differs from your records' })).toBe(tab)
    expect(tab.querySelector('.local-section-badge')?.textContent).toBe('1 differs')
  })

  it.each([null, 0])('shows no badge for a count of %s', async (count) => {
    renderWithCounts(`/taxes?section=summary&year=${year}`, count)
    await readyInputs()
    expect(badge()).toBeNull()
    expect(screen.getByRole('tab', { name: 'Inputs' }).hasAttribute('aria-describedby')).toBe(false)
  })

  it('shows no badge on another year: the count is the current year’s', async () => {
    renderWithCounts(`/taxes?section=summary&year=${year - 1}`, 3)
    await readyInputs()
    expect(badge()).toBeNull()
  })

  it('shows no badge outside the shell, and nothing throws', async () => {
    renderPage(`/taxes?section=summary&year=${year}`)
    await readyInputs()
    expect(badge()).toBeNull()
  })

  it('asks for nothing of its own: the badge costs no request', async () => {
    renderWithCounts(`/taxes?section=summary&year=${year}`, null)
    await readyInputs()
    await waitFor(() => expect(vi.mocked(fetchWithholding)).toHaveBeenCalled())
    const without = vi.mocked(fetchWithholding).mock.calls.length
    cleanup()
    clearSnapshots()
    vi.mocked(fetchWithholding).mockClear()
    renderWithCounts(`/taxes?section=summary&year=${year}`, 3)
    await screen.findByRole('tab', { name: 'Inputs', description: '3 inputs differ from your records' })
    await readyInputs()
    expect(vi.mocked(fetchWithholding).mock.calls.length).toBe(without)
  })
})
