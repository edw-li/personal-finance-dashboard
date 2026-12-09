import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import type { Logged } from '../../api/client'
import type { FilingStatus, StatusFigure, TaxBracketsOut } from '../../types/api'
import { expectInDocumentOrder } from '../../testing/domOrder'
import BracketsEditor from './BracketsEditor'

// JURISDICTIONS, the labels and the status vocabulary stay real (they decide which tables are
// known — the rest are an importer's extras — and the wording); only the writers and the tab
// reader are stubbed.
vi.mock('../../api/taxes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/taxes')>()),
  fetchTaxBrackets: vi.fn(),
  putTaxBrackets: vi.fn(),
  cloneBrackets: vi.fn(),
  // The deductions & credits card's write (2026-12-07 spec §10.2).
  putStatusFigures: vi.fn(),
}))
import { cloneBrackets, fetchTaxBrackets, putStatusFigures, putTaxBrackets } from '../../api/taxes'
// The deductions & credits card's Undo reverts through the activity log (StatusFiguresCard.test's
// posture), and its toast is spied so a test can press the Undo a save offered.
vi.mock('../../api/lifecycle', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/lifecycle')>()),
  undoBatch: vi.fn(),
}))
import { undoBatch } from '../../api/lifecycle'
const toast = vi.hoisted(() => ({ success: vi.fn(), info: vi.fn(), error: vi.fn() }))
vi.mock('../ToastProvider', () => ({ useToast: () => toast }))

it('enables only the changed table, keeps its Save focused, and reports success beside it', async () => {
  const echo = bracketsFixture()
  echo.jurisdictions.federal[0].rate = '0.1100'
  vi.mocked(putTaxBrackets).mockResolvedValueOnce(echo)
  render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
  const federal = save('Federal') as HTMLButtonElement
  expect(federal.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(federal)
  expect(putTaxBrackets).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Federal bracket 1 rate (%)'), { target: { value: '11' } })
  expect(federal.getAttribute('aria-disabled')).not.toBe('true')
  expect(save('State').getAttribute('aria-disabled')).toBe('true')
  federal.focus()
  fireEvent.click(federal)
  expect(federal.disabled).toBe(false)
  expect(federal.getAttribute('aria-busy')).toBe('true')
  await waitFor(() => expect(within(federal.parentElement!).getByRole('status').textContent).toContain('Saved'))
  expect(document.activeElement).toBe(federal)
  expect(federal.getAttribute('aria-disabled')).toBe('true')
})

function bracketsFixture(): TaxBracketsOut {
  return {
    year: 2024,
    filing_status: 'single',
    statuses_with_rows: ['single'],
    jurisdictions: {
      federal: [
        { bracket_index: 1, rate: '0.1000', threshold: '0.00' },
        { bracket_index: 2, rate: '0.3700', threshold: '100000.00' },
      ],
      state: [{ bracket_index: 1, rate: '0.0930', threshold: '0.00' }],
      medicare: [{ bracket_index: 1, rate: '0.0145', threshold: '0.00' }],
      social_security: [],
      // A default SDI table, because the per-person strip SEEDS its drafts from it.
      disability: [{ bracket_index: 1, rate: '0.0100', threshold: '0.00' }],
      capital_gains: [],
    },
    // The roster this status' return covers, and one per-person slot per member: empty
    // lists, i.e. "no table of their own — they walk the default".
    people: [{ id: 1, name: 'Alex' }],
    per_person: [
      { person_id: 1, name: 'Alex', jurisdictions: { social_security: [], disability: [] } },
    ],
    // The tab's deductions & credits (2026-12-07 spec §10.2) and the year's marriage fact (§10.1).
    figures: figuresFixture(),
    married_at_year_end: false,
  }
}

// The three deductions & credits every status' payload carries, in STATUS_FIGURE_KEYS order —
// statutory-style round figures: one stored, one empty with last year's to offer, one with nothing.
function figuresFixture(): StatusFigure[] {
  return [
    { key: 'standard_deduction', label: 'Standard deduction', value: '14600.0000', last_year: '14000.0000' },
    { key: 'state_standard_deduction', label: 'State standard deduction', value: null, last_year: '5500.0000' },
    { key: 'state_exemption_credits', label: 'State exemption credits', value: null, last_year: null },
  ]
}

// The same year seen through another status' tab: the status is on the payload, and
// statuses_with_rows is year-global, so it names every tab that already has tables.
function statusFixture(
  status: FilingStatus,
  withRows: FilingStatus[] = ['single'],
): TaxBracketsOut {
  return { ...bracketsFixture(), filing_status: status, statuses_with_rows: withRows }
}

// The same year on a married-joint return: two people, and Sam already carries a Disability
// table of their own — the employer voluntary plan the strip exists for (1% to 300k, then 0).
function marriedFixture(): TaxBracketsOut {
  return {
    ...statusFixture('married_joint', ['single', 'married_joint']),
    people: [
      { id: 1, name: 'Alex' },
      { id: 4, name: 'Sam' },
    ],
    per_person: [
      { person_id: 1, name: 'Alex', jurisdictions: { social_security: [], disability: [] } },
      {
        person_id: 4,
        name: 'Sam',
        jurisdictions: {
          social_security: [],
          disability: [
            { bracket_index: 1, rate: '0.0100', threshold: '0.00' },
            { bracket_index: 2, rate: '0.0000', threshold: '300000.00' },
          ],
        },
      },
    ],
  }
}

const EMPTY_TABLES = {
  federal: [], state: [], medicare: [], social_security: [], disability: [], capital_gains: [],
}

const rate = (jurisdiction: string, index: number) =>
  screen.getByLabelText(`${jurisdiction} bracket ${index} rate (%)`) as HTMLInputElement
const threshold = (jurisdiction: string, index: number) =>
  screen.getByLabelText(`${jurisdiction} bracket ${index} threshold`) as HTMLInputElement
const save = (jurisdiction: string) =>
  screen.getByRole('button', { name: `Save ${jurisdiction} brackets` })
// Each section's two stacks (2026-12-08 redesign spec §2.7), by how many cards each holds.
const stacks = () =>
  Array.from(document.querySelectorAll('.bracket-section')).map((section) =>
    Array.from(section.querySelectorAll(':scope > .bracket-columns > .bracket-column')).map(
      (column) => column.querySelectorAll(':scope > .bracket-group').length,
    ),
  )

// The popover itself is covered by its shared tests; these flows choose its answer.
const confirmSpy = vi.hoisted(() => vi.fn<(question: string) => boolean>())
vi.mock('../feedback/confirm', () => ({
  useConfirm: () => (options: { title: string }) => Promise.resolve(confirmSpy(options.title)),
}))

beforeEach(() => {
  vi.mocked(putTaxBrackets).mockResolvedValue(bracketsFixture())
  vi.mocked(fetchTaxBrackets).mockImplementation(async (_year: number, status: FilingStatus) => ({
    ...bracketsFixture(),
    filing_status: status,
    // A tab the user has not filled in yet is six EMPTY tables, not a 404.
    jurisdictions: status === 'single' ? bracketsFixture().jurisdictions : EMPTY_TABLES,
  }))
  confirmSpy.mockReturnValue(true)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  // Unsaved tables are mirrored to sessionStorage (§W9): no test inherits another's draft.
  sessionStorage.clear()
})

describe('BracketsEditor', () => {
  it('renders the six jurisdictions in their two sections with rates as percents', () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    // The tab's deductions & credits head it (2026-12-07 spec §10.2); the two sections follow, the
    // income taxes then the payroll taxes (2026-12-08 redesign spec §2.7).
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Deductions & credits',
      'Income tax',
      'Payroll taxes',
    ])
    // A card per table, in its section's order: Capital gains beside the Federal computation it
    // belongs to, Social Security first as FICA reads.
    expect(screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual([
      'Federal brackets',
      'Capital gains brackets',
      'State brackets',
      'Social Security brackets — default for everyone',
      'Medicare brackets',
      'Disability brackets — default for everyone',
    ])
    // rate * 100, trimmed — the stored fraction is never shown to the user. A blurred cell
    // adds AmountInput's echo on top of that (spec §3.3): a percent-kind box speaks "%",
    // the threshold speaks money, and neither reaches state or the wire.
    expect(rate('Federal', 1).value).toBe('10%')
    expect(rate('Federal', 2).value).toBe('37%')
    expect(rate('State', 1).value).toBe('9.3%')
    expect(rate('Medicare', 1).value).toBe('1.45%')
    expect(threshold('Federal', 2).value).toBe('$100,000.00')
    // The hint states the precision the columns keep, because it decides what a typed
    // percent becomes (37.005 -> 37.01) and therefore which saves are refused.
    expect(screen.getByText(/stored as fractions with 4 decimal places/)).toBeTruthy()
  })

  it('saves ONE jurisdiction, converting percents back to fractions', async () => {
    const onSaved = vi.fn()
    const echo = bracketsFixture()
    vi.mocked(putTaxBrackets).mockResolvedValue(echo)
    const initial = bracketsFixture()
    initial.jurisdictions.federal[0].rate = '0.09'
    render(<BracketsEditor brackets={initial} onSaved={onSaved} />)
    fireEvent.change(rate('Federal', 1), { target: { value: '10' } })

    fireEvent.click(save('Federal'))

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(echo))
    // The body carries federal ONLY: a jurisdiction absent from the body is untouched,
    // so shipping all six would replace tables the user never opened. And the percent
    // conversion is pinned here — "37" MUST become "0.37", never 0.37000000000000005.
    expect(vi.mocked(putTaxBrackets)).toHaveBeenCalledWith(2024, {
      filing_status: 'single',
      jurisdictions: {
        federal: [
          { rate: '0.1', threshold: '0.00' },
          { rate: '0.37', threshold: '100000.00' },
        ],
      },
    })
  })

  it('pins the percent->fraction conversion for repeating-binary rates', async () => {
    const initial = bracketsFixture()
    initial.jurisdictions.state[0].rate = '0.09'
    initial.jurisdictions.medicare[0].rate = '0.014'
    render(<BracketsEditor brackets={initial} onSaved={vi.fn()} />)
    fireEvent.change(rate('State', 1), { target: { value: '9.3' } })
    fireEvent.click(save('State'))
    await waitFor(() => expect(vi.mocked(putTaxBrackets)).toHaveBeenCalled())
    // 9.3 / 100 in floats is 0.09299999999999999; string math keeps it exact.
    expect(vi.mocked(putTaxBrackets)).toHaveBeenCalledWith(2024, {
      filing_status: 'single',
      jurisdictions: { state: [{ rate: '0.093', threshold: '0.00' }] },
    })

    // Single-flight: every Save is disabled until the in-flight one settles.
    await waitFor(() => expect(save('State').getAttribute('aria-busy')).not.toBe('true'))
    fireEvent.change(rate('Medicare', 1), { target: { value: '1.450' } })
    vi.mocked(putTaxBrackets).mockClear()
    fireEvent.click(save('Medicare'))
    await waitFor(() => expect(vi.mocked(putTaxBrackets)).toHaveBeenCalled())
    expect(vi.mocked(putTaxBrackets)).toHaveBeenCalledWith(2024, {
      filing_status: 'single',
      jurisdictions: { medicare: [{ rate: '0.0145', threshold: '0.00' }] },
    })
  })

  it('blocks a save that violates the ascending rule, before calling the API', () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    fireEvent.change(threshold('Federal', 2), { target: { value: '0' } })
    fireEvent.click(save('Federal'))

    // Same sentence the API would answer with — one vocabulary, no round trip.
    expect(screen.getByRole('alert').textContent).toContain(
      'federal: thresholds must be strictly ascending',
    )
    expect(vi.mocked(putTaxBrackets)).not.toHaveBeenCalled()
  })

  it('blocks a first threshold that is not 0 and an out-of-range percent', async () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    fireEvent.change(threshold('Federal', 1), { target: { value: '5000' } })
    fireEvent.click(save('Federal'))
    expect(screen.getByRole('alert').textContent).toContain(
      'federal: the first bracket threshold must be 0',
    )

    await act(async () => {})
    fireEvent.change(threshold('Federal', 1), { target: { value: '0' } })
    // A rate typed as a FRACTION-sized number is the Plan 1 mis-scale bug in reverse:
    // 370% never reaches a walk.
    fireEvent.change(rate('Federal', 2), { target: { value: '370' } })
    fireEvent.click(save('Federal'))
    expect(screen.getByRole('alert').textContent).toContain('rate must be between 0% and 100%')
    expect(vi.mocked(putTaxBrackets)).not.toHaveBeenCalled()
  })

  it('refuses exponent notation in a rate, which the server would have accepted', () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    fireEvent.change(rate('Federal', 2), { target: { value: '1e-3' } })
    fireEvent.click(save('Federal'))

    // 0.001 as a percent is in range and Decimal("1e-3") is a legal 0.001, so nothing
    // downstream would have complained: the rate would simply have been stored as 0.1%.
    // This gate is the only thing between that text and the column.
    expect(screen.getByRole('alert').textContent).toContain('federal[2]: rate must be a number')
    expect(vi.mocked(putTaxBrackets)).not.toHaveBeenCalled()
  })

  it('refuses an =-expression in a rate, which the percent cell already marked invalid', () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    fireEvent.change(rate('Federal', 2), { target: { value: '=1/8' } })
    fireEvent.click(save('Federal'))

    // The rate box is kind="percent", whose component refuses "=" outright — so the save
    // must not evaluate behind its back. Left to the money default, "=1/8" would quantize
    // to 0.13 and ship a 0.13% rate the user never saw.
    expect(screen.getByRole('alert').textContent).toContain('federal[2]: rate must be a number')
    expect(vi.mocked(putTaxBrackets)).not.toHaveBeenCalled()
  })

  it('evaluates an =-expression in a threshold, which IS a money cell', async () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    fireEvent.change(threshold('Federal', 2), { target: { value: '=100000+68600' } })
    fireEvent.click(save('Federal'))

    // The other half of the asymmetry above, and the reason it is an asymmetry rather than
    // an oversight: the threshold is money, so expressions stay ON there deliberately (the
    // plan amendment names only the NON-money belts for the opt-out). This pin is what
    // breaks if someone "harmonizes" the two legs to { expressions: false }; the rate
    // beside it rides through as a plain percent either way.
    await waitFor(() =>
      expect(vi.mocked(putTaxBrackets)).toHaveBeenCalledWith(2024, {
        filing_status: 'single',
        jurisdictions: {
          federal: [
            { rate: '0.1', threshold: '0.00' },
            { rate: '0.37', threshold: '168600.00' },
          ],
        },
      }),
    )
  })

  it('echoes a threshold in money WHILE it is typed, in every accepted form', () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    // No blur here: this span is the only echo visible mid-keystroke, so it has to read the
    // same tolerant forms the box accepts — not just the plain decimals it used to gate on.
    fireEvent.change(threshold('Federal', 2), { target: { value: '$1,234' } })
    expect(screen.getByText('$1,234.00').className).toContain('drill-hint')
    // Still in the DOM, in the threshold's own cell (2026-12-08 redesign spec §2.8): taxes.css shows
    // it only while that box has focus, floated over the row below, so the row stays one box tall.
    const echo = threshold('Federal', 2).closest('td')?.querySelector('.bracket-echo')
    expect(echo?.textContent).toBe('$1,234.00')
    expect(echo?.closest('td')?.classList.contains('bracket-threshold-cell')).toBe(true)
  })

  it('adds rows, saves them, and removes one', async () => {
    const echo = bracketsFixture()
    echo.jurisdictions.social_security = [
      { bracket_index: 1, rate: '0.0620', threshold: '0.00' },
      { bracket_index: 2, rate: '0.0000', threshold: '168600.00' },
    ]
    vi.mocked(putTaxBrackets).mockResolvedValue(echo)
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: 'Add Social Security bracket' }))
    // The first row of an empty table is seeded with the threshold the API demands (the
    // seed is the literal "0" the PUT body below carries; "$0.00" is its blurred echo).
    expect(threshold('Social Security', 1).value).toBe('$0.00')
    fireEvent.change(rate('Social Security', 1), { target: { value: '6.2' } })

    fireEvent.click(screen.getByRole('button', { name: 'Add Social Security bracket' }))
    fireEvent.change(rate('Social Security', 2), { target: { value: '0' } })
    fireEvent.change(threshold('Social Security', 2), { target: { value: '168600.00' } })
    fireEvent.click(save('Social Security'))

    await waitFor(() =>
      expect(vi.mocked(putTaxBrackets)).toHaveBeenCalledWith(2024, {
        filing_status: 'single',
        jurisdictions: {
          social_security: [
            { rate: '0.062', threshold: '0' },
            { rate: '0', threshold: '168600.00' },
          ],
        },
      }),
    )
    // The server echo is authoritative: the typed "0" comes back as the stored "0.00". Read
    // FOCUSED — both strings display as "$0.00", so only the raw state tells them apart.
    // act(), not fireEvent.focus: only a real .focus() moves document.activeElement, and
    // only act flushes the state change that swaps the echo for the raw text.
    await waitFor(() => expect(threshold('Social Security', 1).value).toBe('$0.00'))
    act(() => threshold('Social Security', 1).focus())
    expect(threshold('Social Security', 1).value).toBe('0.00')
    act(() => threshold('Social Security', 1).blur())

    fireEvent.click(screen.getByRole('button', { name: 'Remove Social Security bracket 2' }))
    expect(screen.queryByLabelText('Social Security bracket 2 rate (%)')).toBeNull()
  })

  it('compares thresholds AFTER quantizing them the way the server will', async () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add Federal bracket' }))
    fireEvent.change(rate('Federal', 3), { target: { value: '40' } })
    // Two different strings that both store as 100.00. The API quantizes before it checks
    // the rules, so raw-text validation would wave this through into a 422 the user never
    // asked for.
    fireEvent.change(threshold('Federal', 2), { target: { value: '100.001' } })
    fireEvent.change(threshold('Federal', 3), { target: { value: '100.002' } })
    fireEvent.click(save('Federal'))
    expect(screen.getByRole('alert').textContent).toContain(
      'federal: thresholds must be strictly ascending',
    )
    expect(vi.mocked(putTaxBrackets)).not.toHaveBeenCalled()

    await act(async () => {})
    // And the mirror image: 0.001 IS a legal first threshold, because it stores as 0.00.
    fireEvent.change(threshold('Federal', 1), { target: { value: '0.001' } })
    fireEvent.change(threshold('Federal', 3), { target: { value: '200000' } })
    fireEvent.click(save('Federal'))
    await waitFor(() =>
      // The typed text is what ships — the server does the rounding, never the client.
      expect(vi.mocked(putTaxBrackets)).toHaveBeenCalledWith(2024, {
        filing_status: 'single',
        jurisdictions: {
          federal: [
            { rate: '0.1', threshold: '0.001' },
            { rate: '0.37', threshold: '100.001' },
            { rate: '0.4', threshold: '200000' },
          ],
        },
      }),
    )
  })

  it('range-checks a rate at the precision the column keeps', async () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    // 100.006% stores as the fraction 1.0001 — over the ceiling, and the API says so.
    fireEvent.change(rate('Federal', 1), { target: { value: '100.006' } })
    fireEvent.click(save('Federal'))
    expect(screen.getByRole('alert').textContent).toContain('rate must be between 0% and 100%')
    expect(vi.mocked(putTaxBrackets)).not.toHaveBeenCalled()

    await act(async () => {})
    // 100.004% stores as exactly 1.0000, which is the ceiling and legal.
    fireEvent.change(rate('Federal', 1), { target: { value: '100.004' } })
    fireEvent.click(save('Federal'))
    await waitFor(() => expect(vi.mocked(putTaxBrackets)).toHaveBeenCalled())
    expect(vi.mocked(putTaxBrackets).mock.calls[0][1]).toEqual({
      filing_status: 'single',
      jurisdictions: {
        federal: [
          { rate: '1.00004', threshold: '0.00' },
          { rate: '0.37', threshold: '100000.00' },
        ],
      },
    })
  })

  it('confirms before a save that would delete a jurisdiction, and drops the PUT on no', async () => {
    confirmSpy.mockReturnValue(false)
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove Federal bracket 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove Federal bracket 1' }))

    fireEvent.click(save('Federal'))
    // The status is named: the same table exists per (jurisdiction, status), and "Delete all
    // Federal brackets" would be an ambiguous question once there is more than one tab.
    expect(confirmSpy).toHaveBeenCalledWith('Delete all Federal brackets for 2024 (Single)?')
    expect(vi.mocked(putTaxBrackets)).not.toHaveBeenCalled()

    await act(async () => {})
    confirmSpy.mockReturnValue(true)
    fireEvent.click(save('Federal'))
    await waitFor(() =>
      expect(vi.mocked(putTaxBrackets)).toHaveBeenCalledWith(2024, {
        filing_status: 'single',
        jurisdictions: { federal: [] },
      }),
    )
  })

  it('retires a jurisdiction error as soon as one of its cells changes', () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    fireEvent.change(threshold('Federal', 1), { target: { value: '5000' } })
    fireEvent.click(save('Federal'))
    expect(screen.getByRole('alert').textContent).toContain(
      'federal: the first bracket threshold must be 0',
    )

    // The sentence described the table as it was; the keystroke that fixes it also ends it.
    fireEvent.change(threshold('Federal', 1), { target: { value: '0' } })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('reports unsaved work to the page, and stops once the echo lands', async () => {
    const onDirtyChange = vi.fn()
    render(
      <BracketsEditor
        brackets={bracketsFixture()}
        onSaved={vi.fn()}
        onDirtyChange={onDirtyChange}
      />,
    )
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)

    fireEvent.change(rate('Federal', 2), { target: { value: '12' } })
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)

    fireEvent.click(save('Federal'))
    // The echo re-syncs the table, so there is nothing left to discard.
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))
  })

  it('renders a server 422 verbatim', async () => {
    vi.mocked(putTaxBrackets).mockRejectedValue(
      new ApiError('federal: at most 12 brackets per jurisdiction', 422),
    )
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    fireEvent.change(rate('Federal', 1), { target: { value: '11' } })
    fireEvent.click(save('Federal'))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('federal: at most 12 brackets per jurisdiction')
  })
})

describe('BracketsEditor — unsaved tables survive (2026-09-23 spec §W9)', () => {
  // bracketsFixture()'s tables as the boxes hold them: rates in percent, thresholds verbatim.
  const LOADED = {
    federal: [
      { rate: '10', threshold: '0.00' },
      { rate: '37', threshold: '100000.00' },
    ],
    state: [{ rate: '9.3', threshold: '0.00' }],
    medicare: [{ rate: '1.45', threshold: '0.00' }],
    social_security: [],
    disability: [{ rate: '1', threshold: '0.00' }],
    capital_gains: [],
  }
  const EDITED = {
    ...LOADED,
    federal: [
      { rate: '10', threshold: '0.00' },
      { rate: '35', threshold: '100000.00' },
    ],
  }
  const SINGLE = 'finance-tax-brackets-draft:2024:single'
  const MFJ = 'finance-tax-brackets-draft:2024:married_joint'
  const stored = (key: string) => JSON.parse(sessionStorage.getItem(key) ?? 'null') as unknown
  const seed = (key: string, draft: unknown) => sessionStorage.setItem(key, JSON.stringify(draft))

  it('writes the tab’s draft under its year and status, with the tables it was typed over', () => {
    render(<BracketsEditor brackets={bracketsFixture()} yearStatus="single" onSaved={vi.fn()} />)
    expect(sessionStorage.getItem(SINGLE)).toBeNull()
    fireEvent.change(rate('Federal', 2), { target: { value: '35' } })
    expect(stored(SINGLE)).toEqual({ loaded: LOADED, edited: EDITED })
  })

  it('restores it on the next mount, naming the year and the status; Discard puts the saved tables back', () => {
    seed(MFJ, { loaded: LOADED, edited: EDITED })
    render(
      <BracketsEditor
        brackets={statusFixture('married_joint', ['single', 'married_joint'])}
        yearStatus="married_joint"
        onSaved={vi.fn()}
      />,
    )
    expect(rate('Federal', 2).value).toBe('35%')
    expect(
      screen.getByText('Restored unsaved tax tables for 2024 (MFJ) — they are not saved yet.'),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Discard restored entries' }))
    expect(rate('Federal', 2).value).toBe('37%')
    expect(sessionStorage.getItem(MFJ)).toBeNull()
    expect(screen.queryByText(/Restored unsaved/)).toBeNull()
  })

  it('drops a draft typed over tables the server has since changed, and says why', () => {
    seed(SINGLE, { loaded: { ...LOADED, state: [{ rate: '9', threshold: '0.00' }] }, edited: EDITED })
    render(<BracketsEditor brackets={bracketsFixture()} yearStatus="single" onSaved={vi.fn()} />)
    expect(rate('Federal', 2).value).toBe('37%')
    expect(
      screen.getByText(
        'Unsaved tax tables for 2024 (Single) were discarded: the saved values changed since you typed them.',
      ),
    ).toBeTruthy()
    expect(sessionStorage.getItem(SINGLE)).toBeNull()
  })

  it('re-judges a restored draft when a newer payload lands for the same tab (review finding 5)', () => {
    seed(SINGLE, { loaded: LOADED, edited: EDITED })
    const { rerender } = render(
      <BracketsEditor brackets={bracketsFixture()} yearStatus="single" onSaved={vi.fn()} />,
    )
    expect(rate('Federal', 2).value).toBe('35%')
    rerender(<BracketsEditor brackets={bracketsFixture()} yearStatus="single" onSaved={vi.fn()} />)
    expect(rate('Federal', 2).value).toBe('35%') // same tables in a new object: kept

    const moved = bracketsFixture()
    moved.jurisdictions.state = [{ bracket_index: 1, rate: '0.0900', threshold: '0.00' }]
    rerender(<BracketsEditor brackets={moved} yearStatus="single" onSaved={vi.fn()} />)
    expect(rate('Federal', 2).value).toBe('37%')
    expect(rate('State', 1).value).toBe('9%')
    expect(
      screen.getByText(
        'Unsaved tax tables for 2024 (Single) were discarded: the saved values changed since you typed them.',
      ),
    ).toBeTruthy()
    expect(sessionStorage.getItem(SINGLE)).toBeNull()
  })

  it('lets the discarded-draft note go once the user edits a table (code-quality nit)', () => {
    seed(SINGLE, { loaded: { ...LOADED, state: [{ rate: '9', threshold: '0.00' }] }, edited: EDITED })
    render(<BracketsEditor brackets={bracketsFixture()} yearStatus="single" onSaved={vi.fn()} />)
    expect(screen.getByText(/^Unsaved tax tables for 2024 \(Single\) were discarded/)).toBeTruthy()
    fireEvent.change(rate('Federal', 1), { target: { value: '11' } })
    expect(screen.queryByText(/were discarded: the saved values changed/)).toBeNull()
  })

  it('restores another status’ draft when its tab is opened', async () => {
    // The MFJ tab's server tables are six empty ones (the file's fetch mock), and this draft
    // was typed over exactly those.
    const empty = {
      federal: [], state: [], medicare: [], social_security: [], disability: [], capital_gains: [],
    }
    seed(MFJ, { loaded: empty, edited: { ...empty, federal: [{ rate: '12', threshold: '0.00' }] } })
    render(
      <BracketsEditor
        brackets={statusFixture('single', ['single', 'married_joint'])}
        yearStatus="single"
        onSaved={vi.fn()}
      />,
    )
    expect(screen.queryByText(/Restored unsaved/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Married filing jointly' }))
    await waitFor(() => expect(rate('Federal', 1).value).toBe('12%'))
    expect(
      screen.getByText('Restored unsaved tax tables for 2024 (MFJ) — they are not saved yet.'),
    ).toBeTruthy()
  })

  it('an accepted discard on a tab switch forgets the tab being left', async () => {
    render(
      <BracketsEditor
        brackets={statusFixture('single', ['single', 'married_joint'])}
        yearStatus="single"
        onSaved={vi.fn()}
      />,
    )
    fireEvent.change(rate('Federal', 2), { target: { value: '35' } })
    expect(sessionStorage.getItem(SINGLE)).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Married filing jointly' }))
    expect(confirmSpy).toHaveBeenCalledWith('Discard unsaved Single bracket changes for 2024?')
    await waitFor(() => expect(sessionStorage.getItem(SINGLE)).toBeNull())
  })

  it('a save that leaves nothing unsaved clears the draft', async () => {
    const echo = bracketsFixture()
    echo.jurisdictions.federal[1] = { bracket_index: 2, rate: '0.3500', threshold: '100000.00' }
    vi.mocked(putTaxBrackets).mockResolvedValue(echo)
    render(<BracketsEditor brackets={bracketsFixture()} yearStatus="single" onSaved={vi.fn()} />)
    fireEvent.change(rate('Federal', 2), { target: { value: '35' } })
    expect(sessionStorage.getItem(SINGLE)).not.toBeNull()
    fireEvent.click(save('Federal'))
    await waitFor(() => expect(sessionStorage.getItem(SINGLE)).toBeNull())
  })
})

describe('BracketsEditor — filing-status tabs', () => {
  // The tabs, in order, by their full accessible names — each exact, so a mark that is missing, extra
  // or misspelled fails here.
  const expectTabs = (group: HTMLElement, names: string[]) =>
    expect(within(group).getAllByRole('button')).toEqual(
      names.map((name) => within(group).getByRole('button', { name })),
    )
  // A tab by its status label, with or without the "(this year’s status)" mark (§W8) and the
  // "(not set up)" one (2026-12-08 redesign spec §2.2).
  const tab = (name: string) =>
    screen.getByRole('button', { name: new RegExp(`^${name}( \\(this year’s status\\))?( \\(not set up\\))?$`) }) as HTMLButtonElement

  it('says what the tabs are for and marks the year’s own status (2026-09-23 spec §W8)', () => {
    render(
      <BracketsEditor
        brackets={statusFixture('married_joint', ['single', 'married_separate'])}
        yearStatus="married_joint"
        onSaved={vi.fn()}
      />,
    )
    // Not "Filing status": this control picks the tables a Save rewrites; the year's status is
    // the scope row's Change… dialog.
    const group = screen.getByRole('group', { name: 'Tables for status' })
    expect(group.closest('.bracket-status-row')?.querySelector('.bracket-status-label')?.textContent).toBe(
      'Tables for status',
    )
    expect(
      within(group).getByRole('button', { name: 'Married filing jointly (this year’s status)' }),
    ).toBeTruthy()
    // Only the year's own status carries the mark.
    expect(within(group).getByRole('button', { name: 'Single' })).toBeTruthy()
    expect(within(group).getByRole('button', { name: 'Married filing separately' })).toBeTruthy()
  })

  it('offers Single alone when nothing else has tables and the year is filed single', () => {
    render(<BracketsEditor brackets={bracketsFixture()} yearStatus="single" onSaved={vi.fn()} />)
    expect(tab('Single').getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('button', { name: 'Married filing jointly' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Married filing separately' })).toBeNull()
  })

  it('always keeps Single, adds the year’s own status, and adds any status with rows', () => {
    render(
      <BracketsEditor
        brackets={statusFixture('married_joint', ['single', 'married_separate'])}
        yearStatus="married_joint"
        onSaved={vi.fn()}
      />,
    )
    // Single is the clone source and the importer's only status, so it is never hidden; the
    // year's own status is the one the engine walks; and an MFS table entered early stays
    // reachable from a year filed jointly.
    expect(tab('Single').getAttribute('aria-pressed')).toBe('false')
    expect(tab('Married filing jointly').getAttribute('aria-pressed')).toBe('true')
    expect(tab('Married filing separately')).toBeTruthy()
  })

  it('offers both married statuses on a year the household was married at the end of (2026-12-07 spec §10.1)', () => {
    render(
      <BracketsEditor
        brackets={{ ...statusFixture('married_separate'), married_at_year_end: true }}
        yearStatus="married_separate"
        onSaved={vi.fn()}
      />,
    )
    // Either return can be set up — and compared — before the year is filed under it. The joint one
    // has no rows yet, and its tab says so (2026-12-08 redesign spec §2.2).
    expectTabs(screen.getByRole('group', { name: 'Tables for status' }), [
      'Single',
      'Married filing jointly (not set up)',
      'Married filing separately (this year’s status)',
    ])
  })

  it('adds no married tab to a year the household was not married at the end of', () => {
    render(<BracketsEditor brackets={bracketsFixture()} yearStatus="single" onSaved={vi.fn()} />)
    expectTabs(screen.getByRole('group', { name: 'Tables for status' }), ['Single (this year’s status)'])
  })

  it('loads the pressed tab’s tables and edits THAT status', async () => {
    vi.mocked(fetchTaxBrackets).mockResolvedValue({
      ...statusFixture('married_joint'),
      jurisdictions: {
        ...EMPTY_TABLES,
        federal: [{ bracket_index: 1, rate: '0.1200', threshold: '0.00' }],
      },
    })
    render(
      <BracketsEditor
        brackets={statusFixture('single', ['single', 'married_joint'])}
        yearStatus="single"
        onSaved={vi.fn()}
      />,
    )

    fireEvent.click(tab('Married filing jointly'))
    await waitFor(() =>
      expect(vi.mocked(fetchTaxBrackets)).toHaveBeenCalledWith(2024, 'married_joint'),
    )
    await waitFor(() => expect(rate('Federal', 1).value).toBe('12%'))
    // The single table it replaced had two rows; nothing of it is left on screen.
    expect(screen.queryByLabelText('Federal bracket 2 rate (%)')).toBeNull()

    fireEvent.change(rate('Federal', 1), { target: { value: '13' } })
    fireEvent.click(save('Federal'))
    await waitFor(() =>
      expect(vi.mocked(putTaxBrackets)).toHaveBeenCalledWith(2024, {
        filing_status: 'married_joint',
        jurisdictions: { federal: [{ rate: '0.13', threshold: '0.00' }] },
      }),
    )
  })

  it('asks before a tab switch that would discard typed rows', async () => {
    confirmSpy.mockReturnValue(false)
    render(
      <BracketsEditor
        brackets={statusFixture('single', ['single', 'married_joint'])}
        yearStatus="single"
        onSaved={vi.fn()}
      />,
    )
    fireEvent.change(rate('Federal', 2), { target: { value: '12' } })

    fireEvent.click(tab('Married filing jointly'))
    expect(confirmSpy).toHaveBeenCalledWith('Discard unsaved Single bracket changes for 2024?')
    // The answer comes back a microtask later: let it, so "nothing fetched" means the declined
    // confirm stopped the load — not that the load had not been reached yet (review M7).
    await act(async () => {})
    expect(vi.mocked(fetchTaxBrackets)).not.toHaveBeenCalled()
    expect(rate('Federal', 2).value).toBe('12%')
  })

  it('surfaces a tab load failure and stays on the tab that is loaded', async () => {
    vi.mocked(fetchTaxBrackets).mockRejectedValue(new ApiError('brackets unavailable', 503))
    render(
      <BracketsEditor
        brackets={statusFixture('single', ['single', 'married_joint'])}
        yearStatus="single"
        onSaved={vi.fn()}
      />,
    )

    fireEvent.click(tab('Married filing jointly'))
    expect(await screen.findByText('brackets unavailable')).toBeTruthy()
    // Nothing swapped: the single tables are still the ones being edited.
    expect(tab('Single').getAttribute('aria-pressed')).toBe('true')
    expect(rate('Federal', 2).value).toBe('37%')
  })

  it('offers a clone instead of six empty tables on an untouched status tab', () => {
    render(
      <BracketsEditor
        brackets={{ ...statusFixture('married_joint'), jurisdictions: EMPTY_TABLES }}
        yearStatus="married_joint"
        onSaved={vi.fn()}
      />,
    )
    // Not "fill in 42 rows by hand": the year's own single tables are the right SHAPE for
    // every jurisdiction and the right VALUES for the two per-person ones.
    expect(screen.getByRole('button', { name: 'Clone from 2024 single tables' })).toBeTruthy()
    // Person tables are per-worker parameters too: the clone carries them with the defaults.
    expect(
      screen.getByText(/come across correct, including any per-person tables/),
    ).toBeTruthy()
  })

  it('never offers the clone on the single tab, empty or not', () => {
    render(
      <BracketsEditor
        brackets={{ ...bracketsFixture(), jurisdictions: EMPTY_TABLES }}
        yearStatus="single"
        onSaved={vi.fn()}
      />,
    )
    // Single IS the source; a table cannot be cloned from itself.
    expect(screen.queryByRole('button', { name: /clone from/i })).toBeNull()
  })

  it('clones into the active status and badges the tables that need review', async () => {
    vi.mocked(cloneBrackets).mockResolvedValue({
      ...statusFixture('married_joint', ['single', 'married_joint']),
      review_flags: {
        verbatim_ok: ['social_security', 'disability'],
        review: ['federal', 'state', 'capital_gains', 'medicare'],
      },
    })
    const onSaved = vi.fn()
    render(
      <BracketsEditor
        brackets={{ ...statusFixture('married_joint'), jurisdictions: EMPTY_TABLES }}
        yearStatus="married_joint"
        onSaved={onSaved}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Clone from 2024 single tables' }))
    // Source year === target year: the source is always that year's SINGLE tables (§5.5).
    await waitFor(() =>
      expect(vi.mocked(cloneBrackets)).toHaveBeenCalledWith(2024, 2024, 'married_joint'),
    )

    // The rows landed...
    await waitFor(() => expect(rate('Federal', 1).value).toBe('10%'))
    // ...and each table says whether the copy is the answer or only a starting shape.
    expect(screen.getAllByText('review thresholds')).toHaveLength(4)
    expect(screen.getAllByText('copied verbatim — usually correct')).toHaveLength(2)
    // The year's bracket count moved and, when this IS the year's status, so did the
    // summary: the page owns both refreshes.
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
  })

  it('retires a table’s badge once that table has been saved', async () => {
    vi.mocked(cloneBrackets).mockResolvedValue({
      ...statusFixture('married_joint', ['single', 'married_joint']),
      review_flags: { verbatim_ok: [], review: ['federal', 'state'] },
    })
    render(
      <BracketsEditor
        brackets={{ ...statusFixture('married_joint'), jurisdictions: EMPTY_TABLES }}
        yearStatus="married_joint"
        onSaved={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Clone from 2024 single tables' }))
    await waitFor(() => expect(screen.getAllByText('review thresholds')).toHaveLength(2))

    fireEvent.change(rate('Federal', 1), { target: { value: '11' } })
    fireEvent.click(save('Federal'))
    // "Review these thresholds" has nothing left to ask once they have been reviewed and
    // saved; the other table's badge stands.
    await waitFor(() => expect(screen.getAllByText('review thresholds')).toHaveLength(1))
  })

  it('clears the badges when another tab is opened', async () => {
    vi.mocked(cloneBrackets).mockResolvedValue({
      ...statusFixture('married_joint', ['single', 'married_joint']),
      review_flags: { verbatim_ok: [], review: ['federal'] },
    })
    render(
      <BracketsEditor
        // EMPTY, which is what puts the clone button on screen — and a clone is the ONLY
        // thing that ever produces a badge. Seeded tables would make this test pass without
        // a badge ever rendering, which is no test at all.
        brackets={{ ...statusFixture('married_joint'), jurisdictions: EMPTY_TABLES }}
        yearStatus="married_joint"
        onSaved={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Clone from 2024 single tables' }))
    // The badges are really there first, so their absence below means something.
    await waitFor(() =>
      expect(screen.getAllByText('review thresholds').length).toBeGreaterThan(0),
    )
    await waitFor(() => expect(tab('Single').getAttribute('aria-disabled')).not.toBe('true'))

    // They describe the tables that clone just wrote into THIS status. The single tab's
    // tables were the source, not the copy, so carrying the badges across would ask the user
    // to re-check the very numbers they were copied from.
    fireEvent.click(tab('Single'))
    await waitFor(() => expect(tab('Single').getAttribute('aria-pressed')).toBe('true'))
    expect(screen.queryByText('review thresholds')).toBeNull()
  })
})

describe('BracketsEditor — per-person tables', () => {
  // The strip's buttons wear short visible text — the SAME short text sits under both
  // per-worker blocks — and APPEND their context for a reader, so the accessible name still
  // contains the words on the button (WCAG 2.5.3, label in name).
  const addFor = (jurisdiction: string, person: string) =>
    screen.getByRole('button', { name: `Add a table for ${person} — ${jurisdiction}` })
  const removeFor = (jurisdiction: string, person: string) =>
    screen.getByRole('button', {
      name: `Remove — use the default — ${jurisdiction} — ${person}`,
    })

  it('heads the two per-worker blocks as the default for everyone', () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    // Social Security and SDI are the only tables a person may override, so theirs are the
    // only headings that have to say whose they are; the other four are the return's.
    expect(screen.getByText('Social Security brackets — default for everyone')).toBeTruthy()
    expect(screen.getByText('Disability brackets — default for everyone')).toBeTruthy()
    expect(screen.getByText('Federal brackets')).toBeTruthy()
    expect(screen.queryByText('Federal brackets — default for everyone')).toBeNull()
  })

  it('offers to add a person table under each per-worker block', () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    // Once under Social Security and once under Disability — and nowhere else: a person
    // cannot carry a federal, state, Medicare or capital-gains table.
    expect(screen.getAllByRole('button', { name: /^Add a table for Alex/ })).toHaveLength(2)
    expect(addFor('Social Security', 'Alex')).toBeTruthy()
    expect(addFor('Disability', 'Alex')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Add a table for Alex — Federal/ })).toBeNull()
    // Said ONCE, above the first per-person strip (2026-09-13 polish spec §14; audit C3).
    expect(screen.getByText(/the default applies to anyone without their own table/)).toBeTruthy()
  })

  it('seeds a draft from the default table and saves it with the person', async () => {
    const echo: TaxBracketsOut = {
      ...bracketsFixture(),
      jurisdictions: {
        ...bracketsFixture().jurisdictions,
        // A DIFFERENT default rate than the one on screen (1%), so the last assertion below
        // is a real one: a save that re-synced every table from its echo would move the
        // default to 1.1%, and only a save that re-syncs the table it wrote leaves it at 1%.
        disability: [{ bracket_index: 1, rate: '0.0110', threshold: '0.00' }],
      },
      per_person: [
        {
          person_id: 1,
          name: 'Alex',
          jurisdictions: {
            social_security: [],
            disability: [{ bracket_index: 1, rate: '0.0130', threshold: '0.00' }],
          },
        },
      ],
    }
    vi.mocked(putTaxBrackets).mockResolvedValue(echo)
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)

    fireEvent.click(addFor('Disability', 'Alex'))
    // The draft opens pre-filled with the default's rows — a person's table is almost always
    // the default with one number moved, so starting from blank would be a transcription job.
    expect(screen.getByText('Disability — Alex')).toBeTruthy()
    expect(rate('Disability — Alex', 1).value).toBe('1%')
    expect(threshold('Disability — Alex', 1).value).toBe('$0.00')

    fireEvent.change(rate('Disability — Alex', 1), { target: { value: '1.3' } })
    fireEvent.click(save('Disability — Alex'))
    // The PUT names the person, and ONLY the jurisdiction whose table was edited: a person's
    // save never touches the default's rows.
    await waitFor(() =>
      expect(vi.mocked(putTaxBrackets)).toHaveBeenCalledWith(2024, {
        filing_status: 'single',
        person_id: 1,
        jurisdictions: { disability: [{ rate: '0.013', threshold: '0.00' }] },
      }),
    )
    // The echo is authoritative here too, and the strip keeps the table rather than
    // re-offering to add one.
    await waitFor(() => expect(rate('Disability — Alex', 1).value).toBe('1.3%'))
    expect(
      screen.queryByRole('button', { name: 'Add a table for Alex — Disability' }),
    ).toBeNull()
    // The DEFAULT table is still the one being edited: one row at 1%, as it was — NOT the
    // 1.1% the echo carries for it.
    expect(rate('Disability', 1).value).toBe('1%')
  })

  it('renders a stored person table and removes it with an empty PUT', async () => {
    const echo: TaxBracketsOut = {
      ...marriedFixture(),
      per_person: [
        { person_id: 1, name: 'Alex', jurisdictions: { social_security: [], disability: [] } },
        { person_id: 4, name: 'Sam', jurisdictions: { social_security: [], disability: [] } },
      ],
    }
    vi.mocked(putTaxBrackets).mockResolvedValue(echo)
    render(
      <BracketsEditor
        brackets={marriedFixture()}
        yearStatus="married_joint"
        onSaved={vi.fn()}
      />,
    )

    // Sam's own table is on screen with its own cap; Alex, who has none, is only offered one.
    expect(rate('Disability — Sam', 2).value).toBe('0%')
    expect(threshold('Disability — Sam', 2).value).toBe('$300,000.00')
    expect(addFor('Disability', 'Alex')).toBeTruthy()
    expect(removeFor('Disability', 'Sam')).toBeTruthy()

    fireEvent.click(removeFor('Disability', 'Sam'))
    // The same delete-all question the default tables ask, worded for a person — and it says
    // what happens next, because deleting a table is not deleting the tax.
    expect(confirmSpy).toHaveBeenCalledWith(
      "Delete Sam's Disability table for 2024 (Married filing jointly)? They fall back to the default.",
    )
    await waitFor(() =>
      expect(vi.mocked(putTaxBrackets)).toHaveBeenCalledWith(2024, {
        filing_status: 'married_joint',
        person_id: 4,
        jurisdictions: { disability: [] },
      }),
    )
    // An empty list on the echo is not an empty table: it is NO table, so the strip goes back
    // to offering one.
    await waitFor(() => expect(addFor('Disability', 'Sam')).toBeTruthy())
    expect(screen.queryByText('Disability — Sam')).toBeNull()
  })

  it('keys errors and saving per table and person', async () => {
    // A flight that stays open: single-flight is a state only observable mid-request.
    let settle: (echo: TaxBracketsOut) => void = () => {}
    vi.mocked(putTaxBrackets).mockReturnValue(
      new Promise<TaxBracketsOut>((resolve) => {
        settle = resolve
      }),
    )
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)

    fireEvent.click(addFor('Disability', 'Alex'))
    fireEvent.click(save('Disability — Alex'))
    expect(save('Disability — Alex').textContent).toBe('Save')
    expect(save('Disability — Alex').getAttribute('aria-busy')).toBe('true')
    // One save at a time across the WHOLE editor: the person's flight disables the default's
    // Save beside it, and every other jurisdiction's too.
    expect(save('Disability').getAttribute('aria-disabled')).toBe('true')
    expect(save('Federal').getAttribute('aria-disabled')).toBe('true')
    settle(bracketsFixture())
    await waitFor(() => expect(addFor('Disability', 'Alex')).toBeTruthy())

    vi.mocked(putTaxBrackets).mockRejectedValue(
      new ApiError('disability: thresholds must be strictly ascending', 422),
    )
    fireEvent.click(addFor('Disability', 'Alex'))
    fireEvent.click(save('Disability — Alex'))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('disability: thresholds must be strictly ascending')
    // Under ALEX's table and nowhere else — the default below it was not the table refused.
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(alert.closest('.bracket-person')).not.toBeNull()
  })

  it('reports dirty work from a draft person table and returns focus after discarding it', async () => {
    const onDirtyChange = vi.fn()
    render(
      <BracketsEditor
        brackets={bracketsFixture()}
        onSaved={vi.fn()}
        onDirtyChange={onDirtyChange}
      />,
    )
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)

    // A seeded draft is unsaved work like any typed cell: the page's year-switch confirm has
    // to know about it, or the rows vanish without a question.
    fireEvent.click(addFor('Disability', 'Alex'))
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)

    // And the way back out of a draft nobody meant to start: client-side, no request.
    const discard = screen.getByRole('button', { name: 'Discard draft — Disability — Alex' })
    act(() => discard.focus())
    fireEvent.click(discard)
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    expect(vi.mocked(putTaxBrackets)).not.toHaveBeenCalled()
    expect(addFor('Disability', 'Alex')).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(addFor('Disability', 'Alex')))
  })

  it('discards an EMPTY draft on Save instead of deleting a table nobody stored', async () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)

    // The Social Security default has no rows, so the draft seeded from it opens empty —
    // and its Save is a save of nothing.
    fireEvent.click(addFor('Social Security', 'Alex'))
    act(() => save('Social Security — Alex').focus())
    fireEvent.click(save('Social Security — Alex'))

    // Empty rows are a DELETE-ALL only for a table the server actually holds. This one was
    // never written, so there is nothing to warn about and nothing to send: Save does here
    // exactly what Discard draft does, and the offer to add one comes back.
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(vi.mocked(putTaxBrackets)).not.toHaveBeenCalled()
    expect(addFor('Social Security', 'Alex')).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(addFor('Social Security', 'Alex')))
  })

  it('closes the status tabs while a person save is in flight', () => {
    // A flight that never settles: single-flight is a state only observable mid-request.
    vi.mocked(putTaxBrackets).mockReturnValue(new Promise<TaxBracketsOut>(() => {}))
    const tab = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
    render(
      <BracketsEditor
        brackets={statusFixture('single', ['single', 'married_joint'])}
        yearStatus="single"
        onSaved={vi.fn()}
      />,
    )
    expect(tab('Married filing jointly').getAttribute('aria-disabled')).not.toBe('true')

    fireEvent.click(addFor('Disability', 'Alex'))
    fireEvent.click(save('Disability — Alex'))

    // A tab switch replaces every table on screen; the echo of this save re-syncs the table
    // it wrote and re-seats the payload. Landing that on another status' tables would file
    // one status' rows under another's name, so the tabs wait for the flight.
    expect(tab('Married filing jointly').getAttribute('aria-disabled')).toBe('true')
    // The year's own status wears its mark (2026-09-23 spec §W8).
    expect(tab('Single (this year’s status)').getAttribute('aria-disabled')).toBe('true')
    expect(vi.mocked(fetchTaxBrackets)).not.toHaveBeenCalled()
  })

  it('names the act on the button that started it while a removal is in flight', async () => {
    vi.mocked(putTaxBrackets).mockReturnValue(new Promise<TaxBracketsOut>(() => {}))
    render(
      <BracketsEditor
        brackets={marriedFixture()}
        yearStatus="married_joint"
        onSaved={vi.fn()}
      />,
    )

    fireEvent.click(removeFor('Disability', 'Sam'))
    // Remove and Save send the same request, so the progress word has to say WHICH was
    // pressed: a Save reading "Saving…" under a Remove click names the wrong act.
    await waitFor(() => expect(removeFor('Disability', 'Sam').getAttribute('aria-busy')).toBe('true'))
    expect(save('Disability — Sam').getAttribute('aria-busy')).not.toBe('true')
    expect(save('Disability — Sam').textContent).toBe('Save')
  })

  it('reloads the roster and its tables when another status tab is opened', async () => {
    const onDirtyChange = vi.fn()
    vi.mocked(fetchTaxBrackets).mockImplementation(async (_year: number, status: FilingStatus) =>
      status === 'married_joint'
        ? marriedFixture()
        : statusFixture('single', ['single', 'married_joint']),
    )
    render(
      <BracketsEditor
        brackets={statusFixture('single', ['single', 'married_joint'])}
        yearStatus="single"
        onSaved={vi.fn()}
        onDirtyChange={onDirtyChange}
      />,
    )
    // A single return covers one person, and they have no table of their own.
    expect(screen.queryByText('Disability — Sam')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Married filing jointly' }))
    // The strip belongs to the TAB, not to the year: a joint return covers two people, and
    // Sam's stored voluntary-plan table arrives with them.
    await waitFor(() => expect(screen.getByText('Disability — Sam')).toBeTruthy())
    expect(rate('Disability — Sam', 2).value).toBe('0%')
    expect(addFor('Disability', 'Alex')).toBeTruthy()
    // Tables that ARRIVED are not unsaved work — a person table appended by a tab load has
    // to read as clean, or the next tab press asks to discard the server's own rows.
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)

    fireEvent.click(screen.getByRole('button', { name: 'Single (this year’s status)' }))
    // And back: Sam is not on a single return at all, so neither is their table.
    await waitFor(() => expect(screen.queryByText('Disability — Sam')).toBeNull())
    expect(addFor('Disability', 'Alex')).toBeTruthy()
  })

  it('lays each section out in two independent stacks, in its own order, each table over its own strip', () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    // 2026-09-25 polish spec §3.5 (TPC-12d), per section since the 2026-12-08 redesign (§2.7): two
    // stacks, not grid rows — a short card leaves no ragged gap beside a tall one. The fixture's
    // estimated heights (Federal 227 | Capital gains 187, State 187; Social Security 303 | Medicare
    // 187, Disability 245 px) split each section one and two.
    const sections = Array.from(document.querySelectorAll('.bracket-section'))
    expect(sections.map((section) => section.querySelector('h3')?.textContent)).toEqual(['Income tax', 'Payroll taxes'])
    expect(
      sections.map((section) =>
        Array.from(section.querySelectorAll(':scope > .bracket-columns > .bracket-column')).map((column) =>
          Array.from(column.children).map((group) => group.querySelector('h4')?.textContent),
        ),
      ),
    ).toEqual([
      [['Federal brackets'], ['Capital gains brackets', 'State brackets']],
      [['Social Security brackets — default for everyone'], ['Medicare brackets', 'Disability brackets — default for everyone']],
    ])
    const groups = Array.from(document.querySelectorAll('.bracket-column > *'))
    expect(groups).toHaveLength(6)
    expect(groups.every((group) => group.classList.contains('bracket-group'))).toBe(true)
    // A per-worker group holds its default table AND its per-person strip.
    const socialSecurity = screen
      .getByText('Social Security brackets — default for everyone')
      .closest('.bracket-group') as HTMLElement
    expect(socialSecurity.querySelector('form.bracket-block')).toBeTruthy()
    expect(socialSecurity.querySelector('.bracket-person-strip')).toBeTruthy()
    // The helper paragraph is the first thing in the FIRST strip, and nowhere else.
    expect(
      socialSecurity.querySelector('.bracket-person-strip > :first-child')?.textContent,
    ).toMatch(/Per-worker tax/)
    const disability = screen
      .getByText('Disability brackets — default for everyone')
      .closest('.bracket-group') as HTMLElement
    expect(disability.textContent).not.toMatch(/Per-worker tax/)
    // The editor's status control says what it is FOR, so it cannot be mistaken for the year's
    // filing status in the scope row (audit S3).
    const row = screen.getByText('Tables for status').closest('.bracket-status-row') as HTMLElement
    expect(row.contains(screen.getByRole('group', { name: 'Tables for status' }))).toBe(true)
  })

  // Each section is balanced by itself (2026-12-08 redesign spec §2.7): a tall State table stands
  // alone beside Federal and Capital gains while, below, a tall Social Security table stands alone
  // beside Medicare and Disability — one section's split never moves a card of the other. The gap
  // charged per boundary is bracketColumns.test.ts's to pin.
  it('splits each section on its own', () => {
    const row = (rate: string, threshold: string, index: number) => ({ bracket_index: index, rate, threshold })
    const nine = (rate: string) => Array.from({ length: 9 }, (_, i) => row(rate, `${i * 1000}.00`, i + 1))
    const brackets: TaxBracketsOut = {
      ...bracketsFixture(),
      people: [],
      per_person: [],
      jurisdictions: {
        federal: [row('0.1000', '0.00', 1)],
        state: nine('0.0100'),
        medicare: [row('0.0145', '0.00', 1)],
        social_security: nine('0.0620'),
        disability: [row('0.0100', '0.00', 1)],
        capital_gains: [row('0.0000', '0.00', 1)],
      },
    }
    render(<BracketsEditor brackets={brackets} onSaved={vi.fn()} />)
    // Income tax: Federal 187, Capital gains 187 | State 507. Payroll taxes: Social Security 507 |
    // Medicare 187, Disability 187.
    expect(stacks()).toEqual([[2, 1], [1, 2]])
  })

  // The split is read off the SAVED tables and held for the tab: an added row grows its column in
  // place, and the save that stores it never moves a table — or the Save under the pointer — to the
  // other side.
  it('holds the split while rows are added and saved', async () => {
    const echo = bracketsFixture()
    // What the server stores from the rows sent: State's own 9.3% first, then the six typed below.
    echo.jurisdictions.state = Array.from({ length: 7 }, (_, i) => ({
      bracket_index: i + 1,
      rate: i === 0 ? '0.0930' : `0.0${i + 1}00`,
      threshold: `${i * 10000}.00`,
    }))
    vi.mocked(putTaxBrackets).mockResolvedValueOnce(echo)
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    expect(stacks()).toEqual([[1, 2], [1, 2]])
    for (let i = 0; i < 6; i += 1) fireEvent.click(screen.getByRole('button', { name: 'Add State bracket' }))
    expect(stacks()).toEqual([[1, 2], [1, 2]])
    for (let row = 2; row <= 7; row += 1) {
      fireEvent.change(rate('State', row), { target: { value: String(row) } })
      fireEvent.change(threshold('State', row), { target: { value: String((row - 1) * 10000) } })
    }
    // Saved, the stored State is seven rows. Read again, the split would bring Capital gains up beside
    // Federal (227 + 187 against 427); held, State keeps its place and its Save stays where it was.
    fireEvent.click(save('State'))
    await waitFor(() => expect(within(save('State').parentElement!).getByRole('status').textContent).toContain('Saved'))
    expect(rate('State', 7).value).toBe('7%')
    expect(stacks()).toEqual([[1, 2], [1, 2]])
  })
})

describe('BracketsEditor — the tab a link asks for (initialStatus)', () => {
  const tab = (name: string) =>
    screen.getByRole('button', { name: new RegExp(`^${name}( \\(this year’s status\\))?( \\(not set up\\))?$`) }) as HTMLButtonElement

  it('opens the requested tab first, through the load a tab press uses', async () => {
    vi.mocked(fetchTaxBrackets).mockResolvedValue({
      ...statusFixture('married_separate', ['single', 'married_joint']),
      married_at_year_end: true,
      jurisdictions: EMPTY_TABLES,
    })
    render(
      <BracketsEditor
        brackets={{ ...statusFixture('married_joint', ['single', 'married_joint']), married_at_year_end: true }}
        yearStatus="married_joint"
        initialStatus="married_separate"
        onSaved={vi.fn()}
      />,
    )
    // Asked for at mount; until it lands the tabs wait, the requested one wearing the progress.
    expect(vi.mocked(fetchTaxBrackets)).toHaveBeenCalledWith(2024, 'married_separate')
    expect(tab('Married filing separately').getAttribute('aria-busy')).toBe('true')
    expect(tab('Single').getAttribute('aria-disabled')).toBe('true')
    await waitFor(() => expect(tab('Married filing separately').getAttribute('aria-pressed')).toBe('true'))
    // That status' tables and figures are the ones on screen now.
    expect(screen.getByRole('button', { name: 'Clone from 2024 single tables' })).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Save Married filing separately deductions & credits' }),
    ).toBeTruthy()
  })

  it('keeps the card on screen closed until the requested tab lands (review M1)', async () => {
    let land: (next: TaxBracketsOut) => void = () => {}
    vi.mocked(fetchTaxBrackets).mockReturnValueOnce(
      new Promise<TaxBracketsOut>((resolve) => {
        land = resolve
      }),
    )
    render(
      <BracketsEditor
        brackets={{ ...statusFixture('married_joint', ['single', 'married_joint']), married_at_year_end: true }}
        yearStatus="married_joint"
        initialStatus="married_separate"
        onSaved={vi.fn()}
      />,
    )
    const card = (status: string) =>
      screen.getByRole('button', { name: `Save ${status} deductions & credits` }).closest('form') as HTMLFormElement
    // The payload's own card shows until the requested tab replaces it, and takes no typing meanwhile.
    expect(card('Married filing jointly').hasAttribute('inert')).toBe(true)
    await act(async () =>
      land({
        ...statusFixture('married_separate', ['single', 'married_joint']),
        married_at_year_end: true,
        jurisdictions: EMPTY_TABLES,
      }),
    )
    await waitFor(() => expect(card('Married filing separately').hasAttribute('inert')).toBe(false))
  })

  it('stays put, with no request, when the tab asked for is the one on screen', () => {
    render(<BracketsEditor brackets={bracketsFixture()} yearStatus="single" initialStatus="single" onSaved={vi.fn()} />)
    expect(vi.mocked(fetchTaxBrackets)).not.toHaveBeenCalled()
    expect(tab('Single').getAttribute('aria-pressed')).toBe('true')
  })

  it('ignores a status this year shows no tab for', () => {
    render(
      <BracketsEditor brackets={bracketsFixture()} yearStatus="single" initialStatus="married_joint" onSaved={vi.fn()} />,
    )
    expect(vi.mocked(fetchTaxBrackets)).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /^Married filing jointly/ })).toBeNull()
    expect(tab('Single').getAttribute('aria-disabled')).not.toBe('true')
  })

  it('tells the page the tab on screen: none while a tab loads, the tab a clone fills, none at unmount', async () => {
    const shown = vi.fn<(status: FilingStatus | null) => void>()
    let land: (next: TaxBracketsOut) => void = () => {}
    vi.mocked(fetchTaxBrackets).mockReturnValueOnce(
      new Promise<TaxBracketsOut>((resolve) => {
        land = resolve
      }),
    )
    const separate = { ...statusFixture('married_separate', ['single', 'married_joint']), married_at_year_end: true }
    const { unmount } = render(
      <BracketsEditor
        brackets={{ ...statusFixture('married_joint', ['single', 'married_joint']), married_at_year_end: true }}
        yearStatus="married_joint"
        initialStatus="married_separate"
        onTabShown={shown}
        onSaved={vi.fn()}
      />,
    )
    // The requested tab is on its way: the payload's own tab is the one being left.
    expect(shown).toHaveBeenLastCalledWith(null)
    await act(async () => land({ ...separate, jurisdictions: EMPTY_TABLES }))
    expect(shown).toHaveBeenLastCalledWith('married_separate')

    let fill: (next: Awaited<ReturnType<typeof cloneBrackets>>) => void = () => {}
    vi.mocked(cloneBrackets).mockReturnValueOnce(
      new Promise((resolve) => {
        fill = resolve
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Clone from 2024 single tables' }))
    // A clone fills the tab it is on: that tab is still the one on screen while it runs.
    expect(screen.getByRole('button', { name: 'Clone from 2024 single tables' }).getAttribute('aria-busy')).toBe('true')
    expect(shown).toHaveBeenLastCalledWith('married_separate')
    await act(async () => fill({ ...separate, review_flags: { verbatim_ok: [], review: ['federal'] } }))
    expect(shown).toHaveBeenLastCalledWith('married_separate')

    unmount()
    expect(shown).toHaveBeenLastCalledWith(null)
  })

  it('keeps the payload’s tab, with the reason, when the requested one fails to load', async () => {
    vi.mocked(fetchTaxBrackets).mockRejectedValue(new ApiError('brackets unavailable', 503))
    render(
      <BracketsEditor
        brackets={statusFixture('single', ['single', 'married_joint'])}
        yearStatus="single"
        initialStatus="married_joint"
        onSaved={vi.fn()}
      />,
    )
    expect(await screen.findByText('brackets unavailable')).toBeTruthy()
    expect(tab('Single').getAttribute('aria-pressed')).toBe('true')
    await waitFor(() => expect(tab('Married filing jointly').getAttribute('aria-disabled')).not.toBe('true'))
  })
})

describe('BracketsEditor — deductions & credits (2026-12-07 spec §10.2)', () => {
  const tab = (name: string) =>
    screen.getByRole('button', { name: new RegExp(`^${name}( \\(this year’s status\\))?( \\(not set up\\))?$`) }) as HTMLButtonElement
  const box = (label: string) => screen.getByLabelText(label) as HTMLInputElement
  const saveFigures = (status: string) =>
    screen.getByRole('button', { name: `Save ${status} deductions & credits` }) as HTMLButtonElement
  const NOTE_JOINT =
    "Deductions & credits copied from Single — check them: joint figures are normally twice Single's."
  const NOTE_SEPARATE = "Deductions & credits copied from Single — separate returns use Single's figures."
  /** Presses the Undo the latest success toast offered — the provider's job, done by hand. */
  const pressUndo = () =>
    (toast.success.mock.lastCall?.[1] as { action: { onAction: () => Promise<boolean> } }).action.onAction()
  /** A payload whose figures moved: `moved` names the stored values that differ. */
  const withFigures = (base: TaxBracketsOut, moved: Partial<Record<string, string | null>>): TaxBracketsOut => ({
    ...base,
    figures: base.figures.map((figure) =>
      figure.key in moved ? { ...figure, value: moved[figure.key] ?? null } : figure,
    ),
  })

  it('heads every tab with its status’ deductions & credits, above the tables', () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    expectInDocumentOrder(
      screen.getByRole('group', { name: 'Tables for status' }),
      screen.getByText('Deductions & credits'),
      screen.getByRole('heading', { level: 4, name: 'Federal brackets' }),
    )
    // The payload's figures as the card shows them: stored, empty with last year's offer, empty.
    expect(box('Standard deduction').value).toBe('$14,600.00')
    expect(box('State standard deduction').value).toBe('')
    expect(screen.getByText("last year's $5,500.00")).toBeTruthy()
    expect(saveFigures('Single')).toBeTruthy()
  })

  it('draws no card for a payload without figures (a server from before them)', () => {
    render(<BracketsEditor brackets={{ ...bracketsFixture(), figures: [] }} onSaved={vi.fn()} />)
    expect(screen.queryByText('Deductions & credits')).toBeNull()
  })

  it('saves through the editor’s single flight: the tabs and the tables wait for it', async () => {
    let settle: (answer: Logged<TaxBracketsOut>) => void = () => {}
    vi.mocked(putStatusFigures).mockReturnValue(
      new Promise<Logged<TaxBracketsOut>>((resolve) => {
        settle = resolve
      }),
    )
    render(
      <BracketsEditor
        brackets={statusFixture('single', ['single', 'married_joint'])}
        yearStatus="single"
        onSaved={vi.fn()}
      />,
    )
    // A table with work in it, so its Save has something to go quiet ABOUT.
    fireEvent.change(rate('Federal', 1), { target: { value: '11' } })
    expect(save('Federal').getAttribute('aria-disabled')).not.toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Apply suggestion for State standard deduction' }))
    fireEvent.click(saveFigures('Single'))
    expect(vi.mocked(putStatusFigures)).toHaveBeenCalledWith(2024, {
      filing_status: 'single',
      figures: { state_standard_deduction: '5500.0000' },
    })
    // One write at a time across the whole editor: a tab switch would replace the payload the
    // echo is about to land in, and a table save would race it.
    expect(save('Federal').getAttribute('aria-disabled')).toBe('true')
    expect(tab('Married filing jointly').getAttribute('aria-disabled')).toBe('true')
    // The card itself stays open to typing: its echo keeps what is typed meanwhile (review M1).
    expect(saveFigures('Single').closest('form')?.hasAttribute('inert')).toBe(false)

    // The server's answer: Single's figure stored, and the year's list as it stands — joint still has rows.
    const echo = statusFixture('single', ['single', 'married_joint'])
    echo.figures[1] = { ...echo.figures[1], value: '5500.0000' }
    settle({ data: echo, batchId: 'b-1' })
    await waitFor(() => expect(save('Federal').getAttribute('aria-disabled')).not.toBe('true'))
    expect(tab('Married filing jointly').getAttribute('aria-disabled')).not.toBe('true')
  })

  it('takes the echo’s figures into the payload, so nothing reads as unsaved, and tells the page', async () => {
    const echo = bracketsFixture()
    echo.figures[1] = { ...echo.figures[1], value: '5500.0000' }
    vi.mocked(putStatusFigures).mockResolvedValue({ data: echo, batchId: 'b-1' })
    const onSaved = vi.fn()
    const onDirtyChange = vi.fn()
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={onSaved} onDirtyChange={onDirtyChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Apply suggestion for State standard deduction' }))
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    fireEvent.click(saveFigures('Single'))
    // The page refreshes what the figures feed — the estimate, the year's chips — through the
    // door a table save uses.
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(echo))
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))
    // Apply left the focus in the box it filled; as the box reads once it is left:
    act(() => box('State standard deduction').blur())
    expect(box('State standard deduction').value).toBe('$5,500.00')
  })

  it('asks before a tab switch would drop typed figures, and names what would go', async () => {
    confirmSpy.mockReturnValue(false)
    render(
      <BracketsEditor
        brackets={statusFixture('single', ['single', 'married_joint'])}
        yearStatus="single"
        onSaved={vi.fn()}
      />,
    )
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    fireEvent.click(tab('Married filing jointly'))
    expect(confirmSpy).toHaveBeenLastCalledWith('Discard unsaved Single deductions & credits for 2024?')
    // Past the confirm's answer (a microtask away), or "nothing fetched" proves nothing (review M7).
    await act(async () => {})
    expect(vi.mocked(fetchTaxBrackets)).not.toHaveBeenCalled()
    expect(box('State exemption credits').value).toBe('$150.00')

    fireEvent.change(rate('Federal', 2), { target: { value: '12' } })
    fireEvent.click(tab('Married filing jointly'))
    expect(confirmSpy).toHaveBeenLastCalledWith(
      'Discard unsaved Single deductions & credits and bracket changes for 2024?',
    )
  })

  it('an accepted switch drops the typed figures and stops reporting them', async () => {
    // The pressed status answers with rows of its own — as it must have, to be offered as a tab.
    // (The file's default reader answers ['single'], and a status without rows on a year that is
    // neither its own nor married at year-end leaves the tab set once loaded.)
    vi.mocked(fetchTaxBrackets).mockResolvedValue(statusFixture('married_joint', ['single', 'married_joint']))
    const onDirtyChange = vi.fn()
    render(
      <BracketsEditor
        brackets={statusFixture('single', ['single', 'married_joint'])}
        yearStatus="single"
        onSaved={vi.fn()}
        onDirtyChange={onDirtyChange}
      />,
    )
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    // Typed figures are unsaved work to the page too: its year-switch confirm asks about them.
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    fireEvent.click(tab('Married filing jointly'))
    await waitFor(() => expect(tab('Married filing jointly').getAttribute('aria-pressed')).toBe('true'))
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))
    expect(box('State exemption credits').value).toBe('')
    expect(saveFigures('Married filing jointly')).toBeTruthy()
  })

  it('copies the figures with a clone, says what it did, and retires the note on their own save', async () => {
    const cloned = statusFixture('married_joint', ['single', 'married_joint'])
    vi.mocked(cloneBrackets).mockResolvedValue({
      ...cloned,
      review_flags: {
        verbatim_ok: ['social_security', 'disability'],
        review: ['federal', 'state', 'capital_gains', 'medicare'],
        figures: 'review',
      },
    })
    vi.mocked(putTaxBrackets).mockResolvedValue(cloned)
    vi.mocked(putStatusFigures).mockResolvedValue({
      data: {
        ...cloned,
        figures: cloned.figures.map((figure) =>
          figure.key === 'standard_deduction' ? { ...figure, value: '29200.0000' } : figure,
        ),
      },
      batchId: null,
    })
    render(
      <BracketsEditor
        brackets={{
          ...statusFixture('married_joint'),
          jurisdictions: EMPTY_TABLES,
          // An untouched status: no tables, and no figures of its own either.
          figures: figuresFixture().map((figure) => ({ ...figure, value: null })),
        }}
        yearStatus="married_joint"
        onSaved={vi.fn()}
      />,
    )
    expect(screen.getByText(/deductions & credits come across too/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clone from 2024 single tables' }))
    expect(await screen.findByText(NOTE_JOINT)).toBeTruthy()
    // Single's figures landed in the boxes nobody had typed in.
    expect(box('Standard deduction').value).toBe('$14,600.00')

    // A table's save answers that table's badge — not the figures'.
    fireEvent.change(rate('Federal', 1), { target: { value: '11' } })
    fireEvent.click(save('Federal'))
    await waitFor(() => expect(screen.getAllByText('review thresholds')).toHaveLength(3))
    expect(screen.getByText(NOTE_JOINT)).toBeTruthy()

    // Saving the figures is their review.
    fireEvent.change(box('Standard deduction'), { target: { value: '29200' } })
    fireEvent.click(saveFigures('Married filing jointly'))
    await waitFor(() => expect(screen.queryByText(NOTE_JOINT)).toBeNull())
    expect(vi.mocked(putStatusFigures)).toHaveBeenCalledWith(2024, {
      filing_status: 'married_joint',
      figures: { standard_deduction: '29200' },
    })
  })

  it('clears the clone’s figures note with the badges when another tab is opened', async () => {
    vi.mocked(cloneBrackets).mockResolvedValue({
      ...statusFixture('married_separate', ['single', 'married_separate']),
      review_flags: { verbatim_ok: [], review: ['federal'], figures: 'verbatim_ok' },
    })
    render(
      <BracketsEditor
        brackets={{ ...statusFixture('married_separate'), jurisdictions: EMPTY_TABLES }}
        yearStatus="married_separate"
        onSaved={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Clone from 2024 single tables' }))
    expect(await screen.findByText(NOTE_SEPARATE)).toBeTruthy()
    await waitFor(() => expect(tab('Single').getAttribute('aria-disabled')).not.toBe('true'))
    fireEvent.click(tab('Single'))
    await waitFor(() => expect(tab('Single').getAttribute('aria-pressed')).toBe('true'))
    expect(screen.queryByText(NOTE_SEPARATE)).toBeNull()
  })

  it('closes the card while a tab load is out, its Save waiting with the rest (review M1)', async () => {
    let land: (next: TaxBracketsOut) => void = () => {}
    vi.mocked(fetchTaxBrackets).mockReturnValueOnce(
      new Promise<TaxBracketsOut>((resolve) => {
        land = resolve
      }),
    )
    render(
      <BracketsEditor
        brackets={statusFixture('single', ['single', 'married_joint'])}
        yearStatus="single"
        onSaved={vi.fn()}
      />,
    )
    const card = (status: string) => saveFigures(status).closest('form') as HTMLFormElement
    expect(card('Single').hasAttribute('inert')).toBe(false)
    fireEvent.click(tab('Married filing jointly'))
    // The load's payload replaces the card, boxes and all: nothing typed now could survive it, so
    // the card takes no typing until it lands — and its Save waits with the rest of the editor.
    expect(card('Single').hasAttribute('inert')).toBe(true)
    expect(card('Single').getAttribute('aria-busy')).toBe('true')
    expect(saveFigures('Single').getAttribute('aria-disabled')).toBe('true')
    await act(async () => land(statusFixture('married_joint', ['single', 'married_joint'])))
    await waitFor(() => expect(tab('Married filing jointly').getAttribute('aria-pressed')).toBe('true'))
    await waitFor(() => expect(card('Married filing jointly').hasAttribute('inert')).toBe(false))
  })

  it('makes the figures’ Undo wait for another write, and hold the flight while it runs (review M3)', async () => {
    const start = statusFixture('single', ['single', 'married_joint'])
    const saved = withFigures(start, { state_exemption_credits: '150.0000' })
    vi.mocked(putStatusFigures).mockResolvedValueOnce({ data: saved, batchId: 'b-1' })
    render(<BracketsEditor brackets={start} yearStatus="single" onSaved={vi.fn()} />)
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    fireEvent.click(saveFigures('Single'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(tab('Married filing jointly').getAttribute('aria-disabled')).not.toBe('true'))

    // A table save goes out and holds the editor's single flight.
    let answerTable: (echo: TaxBracketsOut) => void = () => {}
    vi.mocked(putTaxBrackets).mockReturnValueOnce(
      new Promise<TaxBracketsOut>((resolve) => {
        answerTable = resolve
      }),
    )
    fireEvent.change(rate('Federal', 1), { target: { value: '11' } })
    fireEvent.click(save('Federal'))
    expect(vi.mocked(putTaxBrackets)).toHaveBeenCalledTimes(1)
    // The Undo waits: refused for now — the toast keeps it for a later press — and nothing is
    // reverted under the table save.
    await act(async () => {
      expect(await pressUndo()).toBe(false)
    })
    expect(vi.mocked(undoBatch)).not.toHaveBeenCalled()
    await act(async () =>
      answerTable({
        ...saved,
        jurisdictions: {
          ...saved.jurisdictions,
          federal: [
            { bracket_index: 1, rate: '0.1100', threshold: '0.00' },
            { bracket_index: 2, rate: '0.3700', threshold: '100000.00' },
          ],
        },
      }),
    )
    await waitFor(() => expect(tab('Married filing jointly').getAttribute('aria-disabled')).not.toBe('true'))

    // Pressed again with the flight free, the Undo holds it for its revert and its re-read: no tab
    // switch and no table save can land under it.
    let reverted: () => void = () => {}
    vi.mocked(undoBatch).mockReturnValueOnce(
      new Promise((resolve) => {
        reverted = () => resolve({} as never)
      }),
    )
    vi.mocked(fetchTaxBrackets).mockResolvedValueOnce(start)
    let undone: Promise<boolean> = Promise.resolve(false)
    act(() => {
      undone = pressUndo()
    })
    expect(vi.mocked(undoBatch)).toHaveBeenCalledWith('b-1')
    expect(tab('Married filing jointly').getAttribute('aria-disabled')).toBe('true')
    fireEvent.change(rate('Federal', 1), { target: { value: '12' } })
    expect(save('Federal').getAttribute('aria-disabled')).toBe('true')
    await act(async () => {
      reverted()
      expect(await undone).toBe(true)
    })
    expect(box('State exemption credits').value).toBe('')
    await waitFor(() => expect(tab('Married filing jointly').getAttribute('aria-disabled')).not.toBe('true'))
    expect(save('Federal').getAttribute('aria-disabled')).not.toBe('true')
  })

  it('an Undo pressed after a tab switch restores its own status, not the tab on screen, and hands focus to the tab (review M4, M7)', async () => {
    const start = statusFixture('single', ['single', 'married_joint'])
    vi.mocked(putStatusFigures).mockResolvedValueOnce({
      data: withFigures(start, { state_exemption_credits: '150.0000' }),
      batchId: 'b-1',
    })
    // Married-joint's own figures, which are what that tab must go on showing.
    vi.mocked(fetchTaxBrackets).mockResolvedValueOnce(
      withFigures(statusFixture('married_joint', ['single', 'married_joint']), { standard_deduction: '29200.0000' }),
    )
    const onSaved = vi.fn()
    render(<BracketsEditor brackets={start} yearStatus="single" onSaved={onSaved} />)
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    fireEvent.click(saveFigures('Single'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(tab('Married filing jointly').getAttribute('aria-disabled')).not.toBe('true'))
    fireEvent.click(tab('Married filing jointly'))
    await waitFor(() => expect(tab('Married filing jointly').getAttribute('aria-pressed')).toBe('true'))
    await waitFor(() => expect(tab('Single').getAttribute('aria-disabled')).not.toBe('true'))
    expect(box('Standard deduction').value).toBe('$29,200.00')

    // The Single card that offered the Undo has gone with the switch; its toast has not.
    vi.mocked(fetchTaxBrackets).mockResolvedValueOnce(start)
    await act(async () => {
      expect(await pressUndo()).toBe(true)
    })
    // Single is reverted and re-read, and the page hears of it (the figures feed its estimate)…
    expect(vi.mocked(undoBatch)).toHaveBeenCalledWith('b-1')
    expect(vi.mocked(fetchTaxBrackets)).toHaveBeenLastCalledWith(2024, 'single')
    expect(onSaved).toHaveBeenLastCalledWith(start)
    // …while the married-joint tab on screen keeps its own figures.
    expect(tab('Married filing jointly').getAttribute('aria-pressed')).toBe('true')
    expect(box('Standard deduction').value).toBe('$29,200.00')
    // The focus the toast's Undo held lands on the tab on screen rather than on the page.
    await waitFor(() => expect(document.activeElement).toBe(tab('Married filing jointly')))
  })

  it('marks a tab "not set up" again when an Undo pressed after a tab switch empties its status', async () => {
    const tabNamed = (name: string) =>
      within(screen.getByRole('group', { name: 'Tables for status' })).getByRole('button', { name })
    // A married year: every status is a tab, whatever it holds. Separate holds nothing yet.
    const married = (status: FilingStatus, withRows: FilingStatus[]): TaxBracketsOut => ({
      ...statusFixture(status, withRows),
      married_at_year_end: true,
    })
    const empty: TaxBracketsOut = {
      ...married('married_separate', ['married_joint', 'single']),
      jurisdictions: EMPTY_TABLES,
      figures: figuresFixture().map((figure) => ({ ...figure, value: null })),
    }
    // Its standard deduction, saved, is its one row: the year lists it.
    vi.mocked(putStatusFigures).mockResolvedValueOnce({
      data: {
        ...withFigures(empty, { standard_deduction: '14600.0000' }),
        statuses_with_rows: ['married_joint', 'married_separate', 'single'],
      },
      batchId: 'b-1',
    })
    render(<BracketsEditor brackets={empty} yearStatus="married_joint" onSaved={vi.fn()} />)
    expect(tabNamed('Married filing separately (not set up)')).toBeTruthy()
    fireEvent.change(box('Standard deduction'), { target: { value: '14600' } })
    fireEvent.click(saveFigures('Married filing separately'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    expect(tabNamed('Married filing separately')).toBeTruthy()

    // Away to joint — its own standard deduction, and Separate listed as set up.
    vi.mocked(fetchTaxBrackets).mockResolvedValueOnce(
      withFigures(married('married_joint', ['married_joint', 'married_separate', 'single']), { standard_deduction: '29200.0000' }),
    )
    const joint = () => tabNamed('Married filing jointly (this year’s status)')
    await waitFor(() => expect(joint().getAttribute('aria-disabled')).not.toBe('true'))
    fireEvent.click(joint())
    await waitFor(() => expect(joint().getAttribute('aria-pressed')).toBe('true'))
    await waitFor(() => expect(tabNamed('Married filing separately').getAttribute('aria-disabled')).not.toBe('true'))

    // The Undo deletes Separate's one row. Its re-read no longer lists it, and its tab says so at once,
    // while the tab on screen keeps its own figures.
    vi.mocked(fetchTaxBrackets).mockResolvedValueOnce(empty)
    await act(async () => {
      expect(await pressUndo()).toBe(true)
    })
    expect(vi.mocked(fetchTaxBrackets)).toHaveBeenLastCalledWith(2024, 'married_separate')
    expect(tabNamed('Married filing separately (not set up)')).toBeTruthy()
    expect(joint().getAttribute('aria-pressed')).toBe('true')
    expect(box('Standard deduction').value).toBe('$29,200.00')
  })

  it('keeps the tab on screen on the bar when a save empties its status, and marks it "not set up"', async () => {
    const tabNamed = (name: string) =>
      within(screen.getByRole('group', { name: 'Tables for status' })).getByRole('button', { name })
    // A year filed single, not married at year-end: Separate is a tab only because it holds one figure.
    const separate: TaxBracketsOut = {
      ...statusFixture('married_separate', ['married_separate', 'single']),
      jurisdictions: EMPTY_TABLES,
    }
    vi.mocked(putStatusFigures).mockResolvedValueOnce({
      data: { ...withFigures(separate, { standard_deduction: null }), statuses_with_rows: ['single'] },
      batchId: 'b-1',
    })
    render(<BracketsEditor brackets={separate} yearStatus="single" onSaved={vi.fn()} />)
    expect(tabNamed('Married filing separately').getAttribute('aria-pressed')).toBe('true')
    fireEvent.change(box('Standard deduction'), { target: { value: '' } })
    fireEvent.click(saveFigures('Married filing separately'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    // The year no longer lists Separate; the pressed tab stays, and says what it holds.
    expect(tabNamed('Married filing separately (not set up)').getAttribute('aria-pressed')).toBe('true')
    expect(tabNamed('Single (this year’s status)')).toBeTruthy()
  })

  /** The page in miniature: a payload per year, the editor keyed as TaxesPage keys it, and an answer
   *  adopted only for the year's own status (TaxesPage's onBracketsSaved). */
  function Page() {
    const [year, setYear] = useState(2024)
    const [detail, setDetail] = useState<Record<number, TaxBracketsOut>>(() => ({
      2024: bracketsFixture(),
      2023: { ...bracketsFixture(), year: 2023 },
    }))
    const brackets = detail[year]
    return (
      <>
        <button type="button" onClick={() => setYear((current) => (current === 2024 ? 2023 : 2024))}>
          Other year
        </button>
        <BracketsEditor
          key={`brackets-${brackets.year}-${brackets.filing_status}`}
          brackets={brackets}
          onSaved={(echo) =>
            setDetail((current) =>
              current[echo.year]?.filing_status === echo.filing_status ? { ...current, [echo.year]: echo } : current,
            )
          }
        />
      </>
    )
  }

  it('an Undo pressed after the editor was remounted lands in the new one (review I2)', async () => {
    vi.mocked(putStatusFigures).mockResolvedValueOnce({
      data: withFigures(bracketsFixture(), { standard_deduction: '15000.0000' }),
      batchId: 'b-1',
    })
    render(<Page />)
    fireEvent.change(box('Standard deduction'), { target: { value: '15000' } })
    fireEvent.click(saveFigures('Single'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    // Away and back: a new editor, seeded from the page's copy of the save's echo.
    fireEvent.click(screen.getByRole('button', { name: 'Other year' }))
    fireEvent.click(screen.getByRole('button', { name: 'Other year' }))
    expect(box('Standard deduction').value).toBe('$15,000.00')

    vi.mocked(fetchTaxBrackets).mockResolvedValueOnce(bracketsFixture())
    await act(async () => {
      expect(await pressUndo()).toBe(true)
    })
    expect(vi.mocked(undoBatch)).toHaveBeenCalledWith('b-1')
    // The re-read reached the page, and the page's newer payload reached the card on screen.
    expect(box('Standard deduction').value).toBe('$14,600.00')
  })

  it('an Undo whose editor went while its save was out is not held by that editor’s flight', async () => {
    let answer: (saved: Logged<TaxBracketsOut>) => void = () => {}
    vi.mocked(putStatusFigures).mockReturnValueOnce(
      new Promise<Logged<TaxBracketsOut>>((resolve) => {
        answer = resolve
      }),
    )
    render(<Page />)
    fireEvent.change(box('Standard deduction'), { target: { value: '15000' } })
    fireEvent.click(saveFigures('Single'))
    // Away while the save is out: the editor that held its flight is gone, holding it for good.
    fireEvent.click(screen.getByRole('button', { name: 'Other year' }))
    await act(async () =>
      answer({ data: withFigures(bracketsFixture(), { standard_deduction: '15000.0000' }), batchId: 'b-1' }),
    )
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: 'Other year' }))
    expect(box('Standard deduction').value).toBe('$15,000.00')

    // A gone editor has no flight to refuse with: the Undo goes through, and lands in the new one.
    vi.mocked(fetchTaxBrackets).mockResolvedValueOnce(bracketsFixture())
    await act(async () => {
      expect(await pressUndo()).toBe(true)
    })
    expect(vi.mocked(undoBatch)).toHaveBeenCalledWith('b-1')
    expect(box('Standard deduction').value).toBe('$14,600.00')
  })
})

describe('BracketsEditor — the 2026-12-08 redesign', () => {
  // Every figure on a payload unset: with no tables either, the status has nothing at all.
  const noFigures = () => figuresFixture().map((figure) => ({ ...figure, value: null }))
  const tabNamed = (name: string) =>
    within(screen.getByRole('group', { name: 'Tables for status' })).getByRole('button', { name })

  it('marks a status with no rows at all "not set up": the tab on screen by its own tables, the rest by the year’s list', async () => {
    vi.mocked(cloneBrackets).mockResolvedValue({
      ...statusFixture('married_joint', ['single', 'married_joint']),
      married_at_year_end: true,
      review_flags: { verbatim_ok: [], review: [] },
    })
    render(
      <BracketsEditor
        brackets={{
          ...statusFixture('married_joint', ['single']),
          married_at_year_end: true,
          jurisdictions: EMPTY_TABLES,
          figures: noFigures(),
        }}
        yearStatus="married_joint"
        onSaved={vi.fn()}
      />,
    )
    // Spec §2.2: the mark is read for a reader too — " (not set up)" after the name, as the year's own
    // status is " (this year’s status)".
    expect(tabNamed('Single')).toBeTruthy()
    expect(tabNamed('Married filing jointly (this year’s status) (not set up)')).toBeTruthy()
    expect(tabNamed('Married filing separately (not set up)')).toBeTruthy()

    // A clone fills the tab on screen, and its mark goes at once — from the tab's own tables, not
    // from a list read before the clone.
    fireEvent.click(screen.getByRole('button', { name: 'Clone from 2024 single tables' }))
    await waitFor(() => expect(tabNamed('Married filing jointly (this year’s status)')).toBeTruthy())
    expect(tabNamed('Married filing separately (not set up)')).toBeTruthy()
  })

  it('counts a status’ deductions & credits, and a person’s own table, as setting it up', () => {
    const { unmount } = render(
      <BracketsEditor
        brackets={{ ...statusFixture('married_joint', ['single']), jurisdictions: EMPTY_TABLES }}
        yearStatus="married_joint"
        onSaved={vi.fn()}
      />,
    )
    // The figures fixture stores a standard deduction: the status has rows, so no mark.
    expect(tabNamed('Married filing jointly (this year’s status)')).toBeTruthy()
    unmount()

    render(
      <BracketsEditor
        brackets={{
          ...marriedFixture(),
          statuses_with_rows: ['single'],
          jurisdictions: EMPTY_TABLES,
          figures: noFigures(),
        }}
        yearStatus="married_joint"
        onSaved={vi.fn()}
      />,
    )
    // Sam's own Disability table is a row of this status: still no mark.
    expect(tabNamed('Married filing jointly (this year’s status)')).toBeTruthy()
  })

  it('paints the pressed tab itself: the status bar slides no indicator under it', () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    const group = screen.getByRole('group', { name: 'Tables for status' })
    // The pressed tab's ink is the accent's own (panels.css .form-tabs): on the bare bar, while an
    // indicator slid under it, it would blink out. formGrammar.test.ts pins the paint.
    expect(group.querySelector('.segmented-indicator')).toBeNull()
    expect(group.classList.contains('segmented-sliding')).toBe(false)
  })

  it('says under each table what the engine applies it to', () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    // Spec §2.8, each line checked against app/services/tax_service.py.
    const note = (title: string) =>
      screen.getByRole('heading', { level: 4, name: title }).closest('.bracket-group')?.querySelector('.bracket-card-note')
        ?.textContent
    expect(note('Federal brackets')).toBe('Applies to ordinary taxable income.')
    expect(note('Capital gains brackets')).toBe('Net capital gains and qualified dividends, stacked on ordinary taxable income.')
    expect(note('State brackets')).toBe('Applies to state taxable income; exemption credits come off the tax.')
    expect(note('Social Security brackets — default for everyone')).toBe(
      'Applies to each earner’s wages; a last 0% row sets the wage base.',
    )
    expect(note('Medicare brackets')).toBe('Applies to all wages on the return, combined.')
    expect(note('Disability brackets — default for everyone')).toBe('Applies to each earner’s wages.')
  })

  it('puts the clone ahead of the deductions & credits it also fills, and the entry rules over the tables', () => {
    render(
      <BracketsEditor
        brackets={{ ...statusFixture('married_joint'), jurisdictions: EMPTY_TABLES }}
        yearStatus="married_joint"
        onSaved={vi.fn()}
      />,
    )
    // Spec §2.2–§2.7, top to bottom: the status bar, the clone, the figures, the rules, the sections.
    expectInDocumentOrder(
      screen.getByRole('group', { name: 'Tables for status' }),
      screen.getByRole('button', { name: 'Clone from 2024 single tables' }),
      screen.getByRole('heading', { level: 3, name: 'Deductions & credits' }),
      screen.getByText(/^Rates are entered as percents/),
      screen.getByRole('heading', { level: 3, name: 'Income tax' }),
      screen.getByRole('heading', { level: 3, name: 'Payroll taxes' }),
    )
  })

  it('removes a row with an × that keeps the row’s full name', () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    const remove = screen.getByRole('button', { name: 'Remove Federal bracket 2' })
    // No word on every row (spec §2.8): the mark is drawn, hidden from readers, and the name is the
    // pointer's tooltip — the title alone, so no reader hears it again as a description.
    expect(remove.textContent).toBe('')
    expect(remove.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
    expect(remove.getAttribute('title')).toBe('Remove Federal bracket 2')
    expect(remove.hasAttribute('aria-label')).toBe(false)
    fireEvent.click(remove)
    expect(screen.queryByLabelText('Federal bracket 2 rate (%)')).toBeNull()
    expect(rate('Federal', 1).value).toBe('10%')
  })

  it('puts an importer’s extra jurisdiction in a third, read-only section', () => {
    render(
      <BracketsEditor
        brackets={{
          ...bracketsFixture(),
          jurisdictions: {
            ...bracketsFixture().jurisdictions,
            local_city: [{ bracket_index: 1, rate: '0.0050', threshold: '0.00' }],
          },
        }}
        onSaved={vi.fn()}
      />,
    )
    // Spec §2.7: after the two sections, "Other (imported)" — shown, never written.
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Deductions & credits',
      'Income tax',
      'Payroll taxes',
      'Other (imported)',
    ])
    const imported = screen.getByRole('heading', { level: 3, name: 'Other (imported)' }).closest('.bracket-section') as HTMLElement
    expect(within(imported).getByRole('heading', { level: 4, name: 'local_city brackets' })).toBeTruthy()
    expect(within(imported).getByText(/so this table is\s+read-only here/)).toBeTruthy()
    expect(within(imported).queryAllByRole('textbox')).toHaveLength(0)
    expect(within(imported).queryAllByRole('button')).toHaveLength(0)
    // Its card is the form grammar's as well (2026-12-08 input pages redesign spec §1): every piece
    // carries the grammar's class beside its own, as the editable cards' do.
    for (const [own, shared] of [
      ['bracket-group', 'form-card'],
      ['bracket-card-title', 'form-card-title'],
      ['bracket-card-note', 'form-card-note'],
    ]) {
      const found = Array.from(imported.querySelectorAll(`.${own}`))
      expect(found.length, own).toBeGreaterThan(0)
      for (const element of found) expect(element.classList.contains(shared), `${own} has ${shared}`).toBe(true)
    }
    expect(stacks()).toEqual([[1, 2], [1, 2], [1]])
  })

  it('stacks the extra jurisdictions a save’s answer brings in one column until the split is read again', async () => {
    const row = { bracket_index: 1, rate: '0.0050', threshold: '0.00' }
    const echo = bracketsFixture()
    echo.jurisdictions.federal[0].rate = '0.1100'
    vi.mocked(putTaxBrackets).mockResolvedValue({
      ...echo,
      jurisdictions: { ...echo.jurisdictions, local_a: [row], local_b: [row] },
    })
    render(<BracketsEditor brackets={bracketsFixture()} yearStatus="single" onSaved={vi.fn()} />)
    expect(stacks()).toEqual([[1, 2], [1, 2]])
    fireEvent.change(rate('Federal', 1), { target: { value: '11' } })
    fireEvent.click(save('Federal'))
    // An importer wrote two jurisdictions meanwhile, and the answer lists them. The held split has no
    // entry for their section: its cards stay together in one stack, and nothing above them moves.
    await waitFor(() => expect(stacks()).toEqual([[1, 2], [1, 2], [2]]))
  })

  it('reads each section’s split again on a tab switch and when a clone fills an empty tab', async () => {
    const row = (rate: string, threshold: string, index: number) => ({ bracket_index: index, rate, threshold })
    vi.mocked(fetchTaxBrackets).mockResolvedValue({
      ...statusFixture('married_joint', ['single', 'married_joint']),
      married_at_year_end: true,
      jurisdictions: {
        ...EMPTY_TABLES,
        federal: [row('0.1000', '0.00', 1)],
        capital_gains: [row('0.0000', '0.00', 1)],
        state: Array.from({ length: 9 }, (_, i) => row('0.0100', `${i * 1000}.00`, i + 1)),
      },
    })
    render(
      <BracketsEditor
        brackets={{ ...statusFixture('single', ['single', 'married_joint']), married_at_year_end: true }}
        yearStatus="single"
        onSaved={vi.fn()}
      />,
    )
    expect(stacks()[0]).toEqual([1, 2])
    fireEvent.click(screen.getByRole('button', { name: /^Married filing jointly/ }))
    // The joint tab's tall State table stands alone: Federal 187 + Capital gains 187 | State 507.
    await waitFor(() => expect(stacks()[0]).toEqual([2, 1]))

    cleanup()
    vi.mocked(cloneBrackets).mockResolvedValue({
      ...statusFixture('married_joint', ['single', 'married_joint']),
      review_flags: { verbatim_ok: [], review: [] },
    })
    render(
      <BracketsEditor
        brackets={{ ...statusFixture('married_joint'), jurisdictions: EMPTY_TABLES }}
        yearStatus="married_joint"
        onSaved={vi.fn()}
      />,
    )
    // Six empty tables weigh the same: Income tax splits two and one...
    expect(stacks()[0]).toEqual([2, 1])
    fireEvent.click(screen.getByRole('button', { name: 'Clone from 2024 single tables' }))
    // ...and the cloned rows are weighed afresh: Federal's two rows stand alone.
    await waitFor(() => expect(stacks()[0]).toEqual([1, 2]))
  })

  it('keeps every add button’s words, a + drawn beside them', () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    const add = screen.getByRole('button', { name: 'Add Federal bracket' })
    expect(add.textContent).toBe('Add bracket')
    expect(add.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
    const offer = screen.getByRole('button', { name: 'Add a table for Alex — Disability' })
    expect(offer.classList.contains('bracket-person-add')).toBe(true)
    expect(offer.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
  })

  // The shared form grammar (2026-12-08 input pages redesign spec §1): every piece carries the
  // grammar's class beside its own, so panels.css draws it and the page's own selectors still hold.
  it('draws with the shared form grammar, beside its own classes', () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    const both = (element: Element | null | undefined, shared: string, own: string) => {
      expect(element, own).toBeTruthy()
      expect(element?.classList.contains(shared), `${own} has ${shared}`).toBe(true)
      expect(element?.classList.contains(own), own).toBe(true)
    }
    const section = document.querySelector('.bracket-section')
    both(section, 'form-section', 'bracket-section')
    both(section?.querySelector(':scope > h3'), 'form-section-title', 'bracket-section-title')
    both(section?.querySelector(':scope > .bracket-columns'), 'form-columns', 'bracket-columns')
    const every = (own: string, shared: string) => {
      const found = Array.from(document.querySelectorAll(`.${own}`))
      expect(found.length, own).toBeGreaterThan(0)
      for (const element of found) expect(element.classList.contains(shared), `${own} has ${shared}`).toBe(true)
    }
    every('bracket-column', 'form-column')
    every('bracket-group', 'form-card')
    every('bracket-card-title', 'form-card-title')
    every('bracket-card-note', 'form-card-note')
    both(document.querySelector('.bracket-status-row'), 'form-bar', 'bracket-status-row')
    both(document.querySelector('.bracket-status-head'), 'form-bar-head', 'bracket-status-head')
    both(document.querySelector('.bracket-status-label'), 'form-bar-label', 'bracket-status-label')
    both(screen.getByRole('group', { name: 'Tables for status' }), 'form-tabs', 'bracket-status-tabs')
    const rules = document.querySelector('p.bracket-rules')
    both(rules, 'form-rules', 'bracket-rules')
    expect(rules?.classList.contains('drill-hint')).toBe(true)
    const offer = screen.getByRole('button', { name: 'Add a table for Alex — Disability' })
    both(offer, 'form-add', 'bracket-person-add')
    // The slot the offer sits in is a cell of the person grid, not an inset panel: only a table is.
    expect(offer.closest('.bracket-person')?.classList.contains('form-inset'), 'the offer slot').toBe(false)
    // A person's own table, once started, is the grammar's inset panel with its own small title.
    fireEvent.click(offer)
    const head = screen.getByRole('heading', { level: 5, name: 'Disability — Alex' })
    both(head, 'form-inset-title', 'bracket-person-head')
    both(head.closest('form'), 'form-inset', 'bracket-person')
  })
})
