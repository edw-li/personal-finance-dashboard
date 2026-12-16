import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import type {
  PaceItem,
  PaycheckBreakdownOut,
  PaycheckPreviewLines,
  PaycheckPreviewOut,
  PaycheckProfileOut,
} from '../../types/api'
import TryItPanel from './TryItPanel'

// One export, because the panel imports one: the write-purity conformance walk
// (sandboxConformance.test.ts) is what proves no writer is reachable from here — a
// `expect(createProfile).not.toHaveBeenCalled()` on a module the panel never imports would
// pass forever while proving nothing.
vi.mock('../../api/paycheck', () => ({ previewPaycheck: vi.fn() }))
import { previewPaycheck } from '../../api/paycheck'
const toast = { success: vi.fn(), info: vi.fn(), error: vi.fn() }
vi.mock('../ToastProvider', () => ({ useToast: () => toast }))

const profile: PaycheckProfileOut = {
  id: 7,
  person_id: 1,
  effective_date: '2026-01-01',
  annual_salary: '100000.00',
  pay_periods_per_year: 24,
  trad_401k_pct: '0.130000000',
  roth_401k_pct: '0.000000000',
  after_tax_401k_pct: '0.030000000',
  espp_pct: '0.110000000',
  withholding_pct: '0.300000000',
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
  fed_withholding_pct: null,
  state_withholding_pct: null,
  notes: null,
}

// Sixteen of the year's 24 checks are behind this fixture, so the two cap targets are the
// server's mid-year answers — deliberately NOT limit/salary or limit/periods, which is the
// arithmetic the chips used to do for themselves (2026-09-09 audit item 5).
const walked = { remaining_checks: 8, remaining_gross: '33333.34' }
const pace = (over: Partial<PaceItem>[] = []): PaceItem[] => [
  { key: 'limit_401k_elective', label: '401(k) elective deferral', annualized: '13000.00', so_far: '8666.67', limit: '24500.00', ratio: '0.5306', tone: 'ok', ...walked, to_cap_rate: '0.475000000' },
  { key: 'limit_415c_total', label: '415(c) total additions (excludes employer match)', annualized: '16000.00', so_far: '10666.67', limit: null, ratio: null, tone: 'ok', ...walked },
  { key: 'limit_hsa_self', label: 'HSA — self-only', annualized: '2400.00', so_far: '1600.00', limit: '4300.00', ratio: '0.5581', tone: 'ok', ...walked, to_cap_per_check: '337.50' },
  { key: 'limit_espp_423', label: 'ESPP §423 annual', annualized: '11000.00', so_far: '5500.00', limit: '25000.00', ratio: '0.4400', tone: 'ok' },
  ...(over as PaceItem[]),
]

const lines = (net: string, savings: string): PaycheckPreviewLines => ({
  gross: '4166.67', trad_401k: '541.67', dental_vision: '12.50', hsa: '100.00', taxable: '3512.50',
  withholding: '1053.75', post_tax: '2458.75', roth_401k: '0.00', after_tax_401k: '125.00', espp: '458.33',
  net_pay: net, savings,
})

const breakdown: PaycheckBreakdownOut = {
  profile, gross: '4166.67', trad_401k: '541.67', dental_vision: '12.50', hsa: '100.00', taxable: '3512.50',
  withholding: '1053.75', post_tax: '2458.75', roth_401k: '0.00', after_tax_401k: '125.00', espp: '458.33',
  net_pay: '1875.42', monthly_net: '3750.84', employer_match: '479.17', warnings: [], pace: pace(),
}

function previewOut(scenarioNet = '1875.42', delta = '0.00'): PaycheckPreviewOut {
  const zero = { ...lines('0.00', '0.00'), gross: '0', trad_401k: '0', dental_vision: '0', hsa: '0', taxable: '0', withholding: '0', post_tax: '0', after_tax_401k: '0', espp: '0' }
  const block = { baseline: lines('1875.42', '1225.00'), scenario: lines(scenarioNet, '1225.00'), delta: { ...zero, net_pay: delta } }
  const monthly = { baseline: lines('3750.84', '2450.00'), scenario: lines('3750.84', '2450.00'), delta: zero }
  return {
    profile,
    per_check: block,
    monthly,
    annual: { baseline: lines('45010.08', '29400.00'), scenario: lines('45010.08', '29400.00'), delta: zero },
    pace: { baseline: pace(), scenario: pace() },
    changed: [],
    warnings: [],
  }
}

function Url() {
  const l = useLocation()
  return <span data-testid="url">{l.pathname + l.search}</span>
}

/** In-page navigations into scenario links — the assistant's deep links, as buttons. TWO of
 *  them, because a second link is a second arrival and has to behave like one. */
function DeepLink() {
  const navigate = useNavigate()
  return (
    <>
      <button type="button" onClick={() => navigate('/paycheck?whatif=trad_401k_pct%3A0.15')}>
        Deep link
      </button>
      <button type="button" onClick={() => navigate('/paycheck?whatif=hsa_per_check%3A250')}>
        Other deep link
      </button>
    </>
  )
}

function mount(entry = '/paycheck', onApply = vi.fn()) {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <TryItPanel profileId={null} personId={null} breakdown={breakdown} onApply={onApply} />
      <Url />
      <DeepLink />
    </MemoryRouter>,
  )
  return onApply
}

const url = () => screen.getByTestId('url').textContent
const toggle = () => screen.getByRole('button', { name: /^(Try it|Close)$/ })

beforeEach(() => {
  localStorage.clear()
  vi.mocked(previewPaycheck).mockImplementation(async () => previewOut())
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('TryItPanel', () => {
  it('turns the ESPP chips off for a non-participant and says why, out loud', async () => {
    render(
      <MemoryRouter initialEntries={['/paycheck']}>
        <TryItPanel
          profileId={null}
          personId={2}
          breakdown={{ ...breakdown, espp_participant: false, espp_participants: ['Edward'] }}
          onApply={vi.fn()}
          defaultOpen
        />
      </MemoryRouter>,
    )
    const reason = "ESPP presets model the household's ESPP plan (Edward's)."
    // A visible line, not only the chips' title (2026-09-23 spec §B1): a hover-only reason is
    // invisible to anyone not hovering, and a disabled chip without one reads as broken.
    expect(await screen.findByText(reason)).toBeTruthy()
    for (const name of ['Max ESPP', 'Stop ESPP']) {
      const chip = screen.getByRole('button', { name }) as HTMLButtonElement
      expect(chip.disabled).toBe(true)
      expect(chip.title).toBe(reason)
    }
  })

  it('says nothing about the plan to a participant or a pre-batch payload', async () => {
    mount()
    fireEvent.click(toggle())
    await screen.findByRole('button', { name: 'Max ESPP' })
    expect(screen.queryByText(/ESPP presets model/)).toBeNull()
    expect((screen.getByRole('button', { name: 'Max ESPP' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('mounts closed and spends no request; opening runs the empty scenario against the shown profile', async () => {
    mount()
    expect(screen.getByRole('heading', { name: /Try changes — effective Jan 1, 2026/ })).toBeTruthy()
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    expect(previewPaycheck).not.toHaveBeenCalled()
    fireEvent.click(toggle())
    await waitFor(() => expect(previewPaycheck).toHaveBeenCalledTimes(1))
    expect(previewPaycheck).toHaveBeenCalledWith({ profile_id: null, person_id: null, overrides: {} })
    expect((screen.getByRole('button', { name: 'Reset to actual' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('arriving with entries opens the card and runs at once; the compare and pace strip read the scenario', async () => {
    vi.mocked(previewPaycheck).mockResolvedValue(previewOut('1958.75', '83.33'))
    mount('/paycheck?whatif=trad_401k_pct%3A0.15')
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    await waitFor(() => expect(previewPaycheck).toHaveBeenCalledWith({ profile_id: null, person_id: null, overrides: { trad_401k_pct: '0.15' } }))
    const row = (await screen.findByText('Net pay')).closest('tr') as HTMLElement
    expect(within(row).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Net pay', '$1,875.42', '$1,958.75', '+$83.33'])
    expect(screen.getByRole('region', { name: 'Contribution pace' })).toBeTruthy()
    // The knob shows its distance from actual.
    expect(screen.getByText('+2.0 pp')).toBeTruthy()
    const impact = document.querySelector('.pay-impact')!
    expect(impact.textContent).toContain('+$83.33')
    expect(impact.textContent).toContain('$1,958.75')
    expect(impact.textContent).toContain('from $1,875.42')
    expect(impact.textContent).toContain('Payroll savings')
    expect(screen.getAllByRole('row')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Show all 12 rows' }))
    expect(screen.getAllByRole('row')).toHaveLength(13)
    fireEvent.click(screen.getByRole('button', { name: 'Changed rows only' }))
    expect(screen.getByRole('button', { name: 'Show all 12 rows' })).toBeTruthy()
  })

  it('starts on one set of actual amounts and keeps pin differences after reset', async () => {
    const sample = previewOut('1900.42', '25.00')
    sample.per_check.delta.gross = '25.00'
    sample.per_check.scenario.gross = '4191.67'
    vi.mocked(previewPaycheck).mockImplementation(async body =>
      body.overrides?.annual_salary ? sample : previewOut())
    mount('/paycheck?whatif=annual_salary%3A110000')
    await screen.findByText('Why take-home changed')
    expect(screen.getByText('Pay and withholding').closest('details')?.open).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Pin this scenario' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reset to actual' }))
    const table = document.querySelector('.compare-table')!
    await waitFor(() => expect(table.querySelectorAll('tbody tr')).toHaveLength(2))
    expect(table.textContent).toContain('$4,191.67')
    fireEvent.click(within(table as HTMLElement).getByRole('button', { name: /Unpin/ }))
    expect(table.querySelectorAll('thead th')).toHaveLength(2)
    expect(table.querySelectorAll('tbody tr')).toHaveLength(12)
    expect(screen.getByText('Actual paycheck')).toBeTruthy()
  })

  it('a drag debounces; release writes the URL replace-style and previews once', async () => {
    vi.useFakeTimers()
    try {
      mount()
      fireEvent.click(toggle())
      await act(async () => {})
      const slider = screen.getByRole('slider', { name: 'Traditional 401(k) slider' })
      fireEvent.input(slider, { target: { value: '0.19' } })
      expect(document.querySelector('.pay-impact-value')?.textContent).toContain('Updating preview')
      fireEvent.input(slider, { target: { value: '0.2' } })
      expect(url()).toBe('/paycheck')
      fireEvent.mouseUp(slider)
      expect(url()).toBe('/paycheck?whatif=trad_401k_pct%3A0.2')
      await act(async () => {})
      expect(previewPaycheck).toHaveBeenLastCalledWith({ profile_id: null, person_id: null, overrides: { trad_401k_pct: '0.2' } })
      expect(previewPaycheck).toHaveBeenCalledTimes(2) // the empty run, then the release
    } finally {
      vi.useRealTimers()
    }
  })

  it('the cap chips apply the server’s targets; a missing limit or an unwalked payload disables one', async () => {
    mount()
    fireEvent.click(toggle())
    await waitFor(() => expect(previewPaycheck).toHaveBeenCalledTimes(1))
    // Verbatim off the pace row — 24,500 / 100,000 and 4,300 / 24 would have been 0.245 and
    // 179.16, the year-at-this-rate figures that land the strip beside the chip on "over".
    fireEvent.click(screen.getByRole('button', { name: 'Max 401(k)' }))
    expect(url()).toBe('/paycheck?whatif=trad_401k_pct%3A0.475') // the Roth subtraction trims
    fireEvent.click(screen.getByRole('button', { name: 'Max HSA' }))
    expect(url()).toBe('/paycheck?whatif=hsa_per_check%3A337.50&whatif=trad_401k_pct%3A0.475')
    fireEvent.click(screen.getByRole('button', { name: 'Max ESPP' }))
    expect(url()).toContain('whatif=espp_pct%3A0.25')
    fireEvent.click(screen.getByRole('button', { name: 'Stop ESPP' }))
    expect(url()).toContain('whatif=espp_pct%3A0')
    expect(url()).not.toContain('espp_pct%3A0.25')
    cleanup()
    // Without an ESPP pace row the limit is unknown: disabled, with the sentence.
    render(
      <MemoryRouter initialEntries={['/paycheck']}>
        <TryItPanel profileId={null} personId={null} breakdown={{ ...breakdown, pace: pace().filter((r) => r.key !== 'limit_espp_423') }} onApply={vi.fn()} />
      </MemoryRouter>,
    )
    fireEvent.click(toggle())
    const chip = screen.getByRole('button', { name: 'Max ESPP' }) as HTMLButtonElement
    expect(chip.disabled).toBe(true)
    expect(chip.title).toContain("Enter this year's ESPP §423 limit in Settings › Limits")
    cleanup()
    // A payload nobody walked — a snapshot warm from before the server carried these figures.
    // The chips wait for the real answer rather than dividing a limit by a salary again.
    const unwalked = pace().map((row) => ({
      ...row,
      remaining_checks: null,
      to_cap_rate: null,
      to_cap_per_check: null,
    }))
    render(
      <MemoryRouter initialEntries={['/paycheck']}>
        <TryItPanel profileId={null} personId={null} breakdown={{ ...breakdown, pace: unwalked }} onApply={vi.fn()} />
      </MemoryRouter>,
    )
    fireEvent.click(toggle())
    for (const name of ['Max 401(k)', 'Max HSA']) {
      const waiting = screen.getByRole('button', { name }) as HTMLButtonElement
      expect(waiting.disabled).toBe(true)
      expect(waiting.title).toBe("This year's paydays are still loading")
    }
  })

  it('the unit toggle switches the compare to the monthly and annual blocks', async () => {
    mount('/paycheck?whatif=trad_401k_pct%3A0.15')
    await screen.findByText('Net pay')
    fireEvent.click(screen.getByRole('button', { name: 'Monthly' }))
    const row = screen.getByText('Net pay').closest('tr') as HTMLElement
    expect(within(row).getAllByRole('cell')[1].textContent).toBe('$3,750.84')
    fireEvent.click(screen.getByRole('button', { name: 'Annual' }))
    expect(within(screen.getByText('Net pay').closest('tr') as HTMLElement).getAllByRole('cell')[1].textContent).toBe('$45,010.08')
  })

  it('Apply hands the pre-filled form seed to the page and writes nothing', async () => {
    const onApply = mount('/paycheck?whatif=trad_401k_pct%3A0.15&whatif=hsa_coverage%3Afamily')
    await screen.findByText('Net pay')
    const apply = screen.getByRole('button', { name: /^Save as profile effective / })
    // The page opens its New profile form in a dialog on it (2026-12-09 dialog surfaces spec §4 row #10).
    expect(apply.getAttribute('aria-haspopup')).toBe('dialog')
    fireEvent.click(apply)
    expect(onApply).toHaveBeenCalledTimes(1)
    const seed = onApply.mock.calls[0][0]
    expect(seed.trad_401k_pct).toBe('15')
    expect(seed.hsa_coverage).toBe('family')
    expect(seed.annual_salary).toBe('100000.00')
    expect(seed.effective_date).toMatch(/^\d{4}-\d{2}-01$/)
  })

  it('no Apply while the scenario is empty', async () => {
    mount()
    fireEvent.click(toggle())
    await waitFor(() => expect(previewPaycheck).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('button', { name: /^Save as profile/ })).toBeNull()
  })

  it('a failed run keeps the last result under the stale line, in the server’s words', async () => {
    mount('/paycheck?whatif=trad_401k_pct%3A0.15')
    await screen.findByText('Net pay')
    vi.mocked(previewPaycheck).mockRejectedValueOnce(new ApiError('trad_401k_pct must be between 0 and 1', 422))
    fireEvent.click(screen.getByRole('button', { name: 'Stop ESPP' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('trad_401k_pct must be between 0 and 1 — this scenario may be showing earlier data.')
    expect(screen.getByText('Net pay')).toBeTruthy()
  })

  it('a navigation into a scenario link opens the card and runs it, page already mounted', async () => {
    mount()
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    expect(previewPaycheck).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Deep link' }))
    // Open on the SAME commit the URL changed on — no frame of closed card, no effect.
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    await waitFor(() =>
      expect(previewPaycheck).toHaveBeenCalledWith({ profile_id: null, person_id: null, overrides: { trad_401k_pct: '0.15' } }),
    )
    // Closing it by hand sticks, even though the URL still holds the knob.
    fireEvent.click(toggle())
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
  })

  it('a DIFFERENT scenario link re-opens a card the user closed by hand', async () => {
    // "Arriving with entries opens the panel and runs immediately" (spec §6) is about the
    // ENTRIES, not about whether there are any: a latch that only remembers "the URL had
    // knobs" swallows every link after the first, so the assistant's second answer would
    // land on a closed card with its scenario invisible in the address bar.
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Deep link' }))
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(toggle())
    expect(toggle().getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(screen.getByRole('button', { name: 'Other deep link' }))
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    await waitFor(() =>
      expect(previewPaycheck).toHaveBeenCalledWith({ profile_id: null, person_id: null, overrides: { hsa_per_check: '250' } }),
    )
  })

  it('a knob back on the profile’s own figure leaves the URL, whichever control moved it', async () => {
    mount('/paycheck?whatif=trad_401k_pct%3A0.15&whatif=hsa_coverage%3Afamily')
    await screen.findByText('Net pay')
    // The slider's caption hands back the profile's 9dp string; "0.13" is the same knob
    // position, so the entry goes rather than being restated.
    fireEvent.click(screen.getByRole('button', { name: 'Reset to 13%' }))
    expect(url()).toBe('/paycheck?whatif=hsa_coverage%3Afamily')
    fireEvent.click(within(screen.getByRole('group', { name: 'HSA coverage' })).getByRole('button', { name: 'Self only' }))
    expect(url()).toBe('/paycheck')
  })

  it('refuses a box spelling the URL grammar would drop, in the box’s own sentence', async () => {
    mount()
    fireEvent.click(toggle())
    await waitFor(() => expect(previewPaycheck).toHaveBeenCalledTimes(1))
    const salary = screen.getByLabelText('Annual salary') as HTMLInputElement
    // Number("200000.") is 200000, but the codec refuses a trailing point — without the
    // fence the URL would take it and drop it on the next render, reverting to actual.
    fireEvent.focus(salary)
    fireEvent.change(salary, { target: { value: '200000.' } })
    fireEvent.blur(salary)
    expect(screen.getByRole('alert').textContent).toBe('Annual salary must be a plain positive amount, like 200000')
    expect(url()).toBe('/paycheck')
    const periods = screen.getByLabelText('Pay periods per year') as HTMLInputElement
    fireEvent.focus(periods)
    fireEvent.change(periods, { target: { value: '26.5' } })
    fireEvent.blur(periods)
    expect(screen.getByText('pay_periods_per_year must be a whole number between 1 and 366')).toBeTruthy()
    expect(url()).toBe('/paycheck')
  })

  it('the coverage toggle and the salary box are knobs too', async () => {
    mount()
    fireEvent.click(toggle())
    await waitFor(() => expect(previewPaycheck).toHaveBeenCalledTimes(1))
    fireEvent.click(within(screen.getByRole('group', { name: 'HSA coverage' })).getByRole('button', { name: 'Family' }))
    expect(url()).toBe('/paycheck?whatif=hsa_coverage%3Afamily')
    const salary = screen.getByLabelText('Annual salary') as HTMLInputElement
    fireEvent.focus(salary)
    fireEvent.change(salary, { target: { value: '$200,000' } })
    fireEvent.blur(salary)
    expect(url()).toBe('/paycheck?whatif=annual_salary%3A200000&whatif=hsa_coverage%3Afamily')
  })

  it('offers the match policy as knobs, under its own disclosure', async () => {
    mount()
    fireEvent.click(toggle())
    await waitFor(() => expect(previewPaycheck).toHaveBeenCalledTimes(1))
    // The shared primitive (2026-09-13 polish spec §11), named as the advanced knob group it is.
    const summary = screen.getByText('Employer match (advanced)')
    expect(summary.closest('details')?.classList.contains('disclosure')).toBe(true)
    const band = screen.getByLabelText('First match band') as HTMLInputElement
    fireEvent.focus(band)
    fireEvent.change(band, { target: { value: '8000' } })
    fireEvent.blur(band)
    // The knob reaches the server through the URL, like every other one on this panel.
    expect(url()).toBe('/paycheck?whatif=match_band_1%3A8000')
  })

  it('defaultOpen mounts the card open with no toggle, keeps Reset, and runs at once', async () => {
    render(
      <MemoryRouter initialEntries={['/paycheck']}>
        <TryItPanel profileId={null} personId={null} breakdown={breakdown} onApply={vi.fn()} defaultOpen />
      </MemoryRouter>,
    )
    // The Try changes tab IS the sandbox (2026-09-13 polish spec §8): no "Try it" gate, no Close.
    expect(screen.queryByRole('button', { name: /^(Try it|Close)$/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Reset to actual' })).toBeTruthy()
    // The eyebrow reads like the tab it lives on — not a third name for one thing (audit C2).
    expect(screen.getByRole('heading', { name: /Try changes — effective Jan 1, 2026/ })).toBeTruthy()
    await waitFor(() =>
      expect(previewPaycheck).toHaveBeenCalledWith({ profile_id: null, person_id: null, overrides: {} }),
    )
  })

  it('degrades to a note when a 2xx preview body has no pace or unit blocks', async () => {
    // The wire is not a type: an older server or a trimming proxy can answer 200 with a body this
    // card cannot draw. Before the guard, `result.pace.scenario` threw DURING RENDER — and since
    // the Try changes tab mounts this card open (spec §8), RouteBoundary blanked the whole
    // Paycheck route, tab strip and all, past a reload (lane V, 2026-09-13).
    vi.mocked(previewPaycheck).mockResolvedValue({} as unknown as PaycheckPreviewOut)
    render(
      <MemoryRouter initialEntries={['/paycheck']}>
        <TryItPanel profileId={null} personId={null} breakdown={breakdown} onApply={vi.fn()} defaultOpen />
      </MemoryRouter>,
    )
    await waitFor(() => expect(previewPaycheck).toHaveBeenCalledTimes(1))
    // The card is still THERE — its heading, its knobs and its Reset — with one sentence where
    // the compare table would be.
    expect(
      await screen.findByText(/Preview unavailable — the server answered without the lines/),
    ).toBeTruthy()
    expect(screen.getByRole('heading', { name: /Try changes — effective Jan 1, 2026/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reset to actual' })).toBeTruthy()
    expect(screen.getByLabelText('Traditional 401(k)')).toBeTruthy()
  })
})

describe('TryItPanel — the plan range (2026-12-06 spec §7)', () => {
  it("runs the ESPP slider to the plan's 25%, a whole percent a step", async () => {
    mount()
    fireEvent.click(toggle())
    const slider = await screen.findByRole('slider', { name: 'ESPP slider' })
    expect(slider.getAttribute('max')).toBe('0.25')
    expect(slider.getAttribute('step')).toBe('0.01')
    fireEvent.click(screen.getByRole('button', { name: 'About Plan range: 1–25% of…' }))
    expect(screen.getByRole('tooltip').textContent).toBe('Plan range: 1–25% of eligible pay')
  })

  it('says why Max ESPP stopped short of the next whole percent', async () => {
    // A practical cap on the check's own pace row and on the preview's: 11,000 of 21,250 is 0.5176.
    const soft = (rows: PaceItem[]): PaceItem[] =>
      rows.map((row) =>
        row.key === 'limit_espp_423' ? { ...row, soft_limit: '21250.00', soft_ratio: '0.5176' } : row,
      )
    vi.mocked(previewPaycheck).mockImplementation(async () => {
      const out = previewOut()
      return { ...out, pace: { baseline: soft(out.pace.baseline), scenario: soft(out.pace.scenario) } }
    })
    render(
      <MemoryRouter initialEntries={['/paycheck']}>
        <TryItPanel profileId={null} personId={null} breakdown={{ ...breakdown, pace: soft(pace()) }} onApply={vi.fn()} />
        <Url />
      </MemoryRouter>,
    )
    fireEvent.click(toggle())
    await waitFor(() => expect(previewPaycheck).toHaveBeenCalledTimes(1))
    // 21,250 / 100,000 = 0.2125 → 21 %; 22 % of 100,000 is 22,000, which is 750 over the cap.
    const reason = 'Max ESPP stops at 21% — 22% would put about $750 over the cap, refunded after the purchase.'
    const chip = screen.getByRole('button', { name: 'Max ESPP' }) as HTMLButtonElement
    expect(chip.title).toBe(reason)
    // On the card only once the scenario sits on the chip's rate.
    expect(screen.queryByText(reason)).toBeNull()
    fireEvent.click(chip)
    expect(url()).toBe('/paycheck?whatif=espp_pct%3A0.21')
    expect(await screen.findByText(reason)).toBeTruthy()
  })
})
