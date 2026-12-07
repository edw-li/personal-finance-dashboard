import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import type { EsppFollowUpOut, PaycheckFollowUpOut, ReviewFollowUpsOut } from '../../types/api'
import ToastProvider from '../ToastProvider'
import ReviewFollowUps from './ReviewFollowUps'

vi.mock('../../api/comp', () => ({ fetchFollowUps: vi.fn() }))
vi.mock('../../api/paycheck', () => ({ createProfileLogged: vi.fn(), updateProfileLogged: vi.fn() }))
vi.mock('../../api/espp', () => ({ updatePeriodLogged: vi.fn() }))
vi.mock('../../api/lifecycle', () => ({ undoBatch: vi.fn() }))
import { fetchFollowUps } from '../../api/comp'
import { updatePeriodLogged } from '../../api/espp'
import { undoBatch } from '../../api/lifecycle'
import { createProfileLogged, updateProfileLogged } from '../../api/paycheck'

// --- fixtures (every figure invented — the repository is public) ----------------------
// A raise to 125,000 from Dec 1, 2030: the earner's profile in force that day, copied with the
// new date and salary; an ESPP window open across the raise whose eligible pay moves from
// 55,000 to 58,750; and the year whose tax inputs the raise touches.

const PAYCHECK: PaycheckFollowUpOut = {
  person_id: 1,
  person_name: 'Sam',
  effective_date: '2030-12-01',
  annual_salary: '125000.00',
  exists: false,
  existing_profile_id: null,
  existing_salary: null,
  body: {
    person_id: 1,
    effective_date: '2030-12-01',
    annual_salary: '125000.00',
    pay_periods_per_year: 24,
    trad_401k_pct: '0.060000000',
    espp_pct: '0.100000000',
    withholding_pct: '0.220000000',
    notes: null,
  },
}

const ESPP: EsppFollowUpOut = {
  period_id: 7,
  label: '2030 H2',
  start_date: '2030-09-01',
  end_date: '2031-02-28',
  current_base: '55000.00',
  suggested_base: '58750.00',
  contribution_pct: '0.100000000',
}

const FOLLOW_UPS: ReviewFollowUpsOut = { paycheck: PAYCHECK, espp_periods: [ESPP], tax_year: 2030 }

// Sam already has a profile dated Dec 1, 2030 at another salary (118,000): a POST of `body` would
// 409 on the date, so the step is to move that profile's salary instead.
const SAME_DAY: PaycheckFollowUpOut = { ...PAYCHECK, existing_profile_id: 9, existing_salary: '118000.00' }

function renderStrip(eventId = 4, label = 'FY32 Accelerated Focal') {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <ReviewFollowUps eventId={eventId} label={label} />
      </ToastProvider>
    </MemoryRouter>,
  )
}

const strip = () => document.querySelector('.comp-followups') as HTMLElement
const polite = () => document.querySelector('.toast-region:not(.toast-region-alert)')?.textContent ?? ''

beforeEach(() => {
  vi.mocked(fetchFollowUps).mockReset()
  vi.mocked(createProfileLogged).mockReset()
  vi.mocked(updateProfileLogged).mockReset()
  vi.mocked(updatePeriodLogged).mockReset()
  vi.mocked(undoBatch).mockReset()
  vi.mocked(fetchFollowUps).mockResolvedValue(FOLLOW_UPS)
})

afterEach(() => {
  cleanup()
})

describe('ReviewFollowUps — what a saved review implies elsewhere', () => {
  it('offers each next step in words: the paycheck profile, the ESPP window, the tax year', async () => {
    renderStrip()
    expect(await screen.findByRole('heading', { name: 'Next steps for FY32 Accelerated Focal' })).toBeTruthy()
    expect(fetchFollowUps).toHaveBeenCalledWith(4)
    const paycheck = screen.getByRole('button', { name: /^Add paycheck profile/ })
    expect(paycheck.textContent).toBe('Add paycheck profile · Sam: $125,000 from Dec 1, 2030')
    const espp = screen.getByRole('button', { name: /^Update ESPP eligible pay/ })
    expect(espp.textContent).toBe('Update ESPP eligible pay · 2030 H2: $55,000.00 → $58,750.00')
    const taxes = screen.getByRole('link', { name: 'Review 2030 tax inputs' })
    expect(taxes.getAttribute('href')).toBe('/taxes?section=inputs&year=2030')
    expect(within(strip()).getByText('Tax inputs stay manual — update salary, pay periods left and the checkpoint')).toBeTruthy()
  })

  it('adds the paycheck profile as the server drafted it, with an Undo, then says it is done', async () => {
    vi.mocked(createProfileLogged).mockResolvedValue({ data: {} as never, batchId: 'pay-batch' })
    renderStrip()
    fireEvent.click(await screen.findByRole('button', { name: /^Add paycheck profile/ }))
    vi.mocked(fetchFollowUps).mockResolvedValue({ ...FOLLOW_UPS, paycheck: { ...PAYCHECK, exists: true } })

    await waitFor(() => expect(polite()).toContain('Paycheck profile added — review its withholding on Paycheck'))
    expect(createProfileLogged).toHaveBeenCalledWith(PAYCHECK.body)
    // The words carry it — a state, whoever put the profile there; the toast said what was just
    // done. The ✓ only repeats them, hidden from a screen reader like every verdict.
    const done = await within(strip()).findByText('Paycheck profile in place — Sam: $125,000 from Dec 1, 2030')
    expect(done.querySelector('[aria-hidden="true"]')?.textContent).toBe('✓')
    expect(within(strip()).getByRole('link', { name: 'Review its withholding on Paycheck' }).getAttribute('href')).toBe('/paycheck')
    expect(screen.queryByRole('button', { name: /^Add paycheck profile/ })).toBeNull()

    vi.mocked(undoBatch).mockResolvedValue({} as never)
    vi.mocked(fetchFollowUps).mockResolvedValue(FOLLOW_UPS)
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(polite()).toContain('Undone — the Dec 1, 2030 paycheck profile is gone'))
    expect(undoBatch).toHaveBeenCalledWith('pay-batch')
    expect(await screen.findByRole('button', { name: /^Add paycheck profile/ })).toBeTruthy()
  })

  it('updates the profile already dated on the raise day to the new salary, with an Undo', async () => {
    vi.mocked(fetchFollowUps).mockResolvedValue({ ...FOLLOW_UPS, paycheck: SAME_DAY })
    vi.mocked(updateProfileLogged).mockResolvedValue({ data: {} as never, batchId: 'salary-batch' })
    renderStrip()
    const update = await screen.findByRole('button', { name: /^Update paycheck profile/ })
    // The salary it overwrites first, as the ESPP chip shows its base: nothing changes unseen.
    expect(update.textContent).toBe('Update paycheck profile · Sam: $118,000 → $125,000 from Dec 1, 2030')

    vi.mocked(fetchFollowUps).mockResolvedValue({ ...FOLLOW_UPS, paycheck: { ...SAME_DAY, exists: true } })
    fireEvent.click(update)
    await waitFor(() =>
      expect(polite()).toContain('Updated the Dec 1, 2030 paycheck profile to $125,000 — review its withholding on Paycheck'),
    )
    // Only the salary moves: the profile keeps the elections it already holds.
    expect(updateProfileLogged).toHaveBeenCalledWith(9, { annual_salary: '125000.00' })
    expect(createProfileLogged).not.toHaveBeenCalled()
    // The server now finds the date AND the salary: the same done state an added profile reaches,
    // with no "from" figure left to show.
    expect(await within(strip()).findByText('Paycheck profile in place — Sam: $125,000 from Dec 1, 2030')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Update paycheck profile/ })).toBeNull()

    vi.mocked(undoBatch).mockResolvedValue({} as never)
    vi.mocked(fetchFollowUps).mockResolvedValue({ ...FOLLOW_UPS, paycheck: SAME_DAY })
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(polite()).toContain('Undone — the Dec 1, 2030 paycheck profile is back to $118,000'))
    expect(undoBatch).toHaveBeenCalledWith('salary-batch')
    expect(await screen.findByRole('button', { name: /^Update paycheck profile/ })).toBeTruthy()
  })

  it('never offers an Add the date would refuse once a profile already holds the raise day', async () => {
    vi.mocked(fetchFollowUps).mockResolvedValue({ ...FOLLOW_UPS, paycheck: SAME_DAY })
    renderStrip()
    expect(await screen.findByRole('button', { name: /^Update paycheck profile/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Add paycheck profile/ })).toBeNull()
  })

  it('moves the ESPP window’s eligible pay to the suggestion, with an Undo', async () => {
    vi.mocked(updatePeriodLogged).mockResolvedValue({ data: {} as never, batchId: 'espp-batch' })
    renderStrip()
    fireEvent.click(await screen.findByRole('button', { name: /^Update ESPP eligible pay/ }))
    vi.mocked(fetchFollowUps).mockResolvedValue({ ...FOLLOW_UPS, espp_periods: [] })

    await waitFor(() => expect(polite()).toContain('Updated 2030 H2 eligible pay to $58,750.00'))
    expect(updatePeriodLogged).toHaveBeenCalledWith(7, { semi_annual_base: '58750.00' })
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Update ESPP eligible pay/ })).toBeNull())

    vi.mocked(undoBatch).mockResolvedValue({} as never)
    vi.mocked(fetchFollowUps).mockResolvedValue(FOLLOW_UPS)
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(polite()).toContain('Undone — 2030 H2 eligible pay is back to $55,000.00'))
    expect(undoBatch).toHaveBeenCalledWith('espp-batch')
  })

  it('holds the chip busy until the strip has read what is left: a second press sends nothing', async () => {
    vi.mocked(createProfileLogged).mockResolvedValue({ data: {} as never, batchId: 'pay-batch' })
    renderStrip()
    const add = await screen.findByRole('button', { name: /^Add paycheck profile/ })
    let answer!: (value: ReviewFollowUpsOut) => void
    vi.mocked(fetchFollowUps).mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    fireEvent.click(add)
    // The write has landed — its toast is up — but the read of what is left has not.
    await waitFor(() => expect(polite()).toContain('Paycheck profile added'))
    expect(add.getAttribute('aria-busy')).toBe('true')
    fireEvent.click(add)
    expect(createProfileLogged).toHaveBeenCalledTimes(1)

    await act(async () => answer({ ...FOLLOW_UPS, paycheck: { ...PAYCHECK, exists: true } }))
    expect(screen.queryByRole('button', { name: /^Add paycheck profile/ })).toBeNull()
    expect(screen.getByRole('button', { name: /^Update ESPP eligible pay/ }).getAttribute('aria-disabled')).toBeNull()
  })

  it('hands the caret on after a write: the next step left, else the Paycheck link, else the heading', async () => {
    // A second ESPP window (invented), so the strip reads: paycheck, 2030 H2, 2031 H1.
    const LATER: EsppFollowUpOut = { ...ESPP, period_id: 8, label: '2031 H1', start_date: '2031-03-01', end_date: '2031-08-31' }
    const DONE = { ...PAYCHECK, exists: true }
    vi.mocked(fetchFollowUps).mockResolvedValue({ ...FOLLOW_UPS, espp_periods: [ESPP, LATER] })
    vi.mocked(createProfileLogged).mockResolvedValue({ data: {} as never, batchId: 'pay-batch' })
    vi.mocked(updatePeriodLogged).mockResolvedValue({ data: {} as never, batchId: 'espp-batch' })
    // A keyboard press: the caret is on the chip when it is activated.
    const press = async (name: RegExp) => {
      const chip = await screen.findByRole('button', { name })
      chip.focus()
      fireEvent.click(chip)
    }
    const focused = () => document.activeElement?.textContent ?? ''
    renderStrip()

    // The paycheck step done: the next chip still to do.
    vi.mocked(fetchFollowUps).mockResolvedValue({ ...FOLLOW_UPS, paycheck: DONE, espp_periods: [ESPP, LATER] })
    await press(/^Add paycheck profile/)
    await waitFor(() => expect(focused()).toBe('Update ESPP eligible pay · 2030 H2: $55,000.00 → $58,750.00'))

    // The last chip done: none after it, so the nearest one before it.
    vi.mocked(fetchFollowUps).mockResolvedValue({ ...FOLLOW_UPS, paycheck: DONE, espp_periods: [ESPP] })
    await press(/2031 H1/)
    await waitFor(() => expect(focused()).toBe('Update ESPP eligible pay · 2030 H2: $55,000.00 → $58,750.00'))

    // No chip left: the done line's link, the step that follows a new profile.
    vi.mocked(fetchFollowUps).mockResolvedValue({ ...FOLLOW_UPS, paycheck: DONE, espp_periods: [] })
    await press(/2030 H2/)
    const paycheckLink = await screen.findByRole('link', { name: 'Review its withholding on Paycheck' })
    await waitFor(() => expect(document.activeElement).toBe(paycheckLink))
    cleanup()

    // Nothing left to press at all: the strip's own heading, never <body>.
    vi.mocked(fetchFollowUps).mockResolvedValue({ paycheck: null, espp_periods: [ESPP], tax_year: 2030 })
    renderStrip()
    vi.mocked(fetchFollowUps).mockResolvedValue({ paycheck: null, espp_periods: [], tax_year: 2030 })
    await press(/^Update ESPP eligible pay/)
    const heading = await screen.findByRole('heading', { name: 'Next steps for FY32 Accelerated Focal' })
    await waitFor(() => expect(document.activeElement).toBe(heading))
    expect(heading.getAttribute('tabindex')).toBe('-1')
  })

  it('hands the caret to the chip an Undo brings back', async () => {
    vi.mocked(updatePeriodLogged).mockResolvedValue({ data: {} as never, batchId: 'espp-batch' })
    renderStrip()
    const chip = await screen.findByRole('button', { name: /^Update ESPP eligible pay/ })
    vi.mocked(fetchFollowUps).mockResolvedValue({ ...FOLLOW_UPS, espp_periods: [] })
    chip.focus()
    fireEvent.click(chip)
    // The window done, the caret moved back to the step still left: the paycheck chip.
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^Add paycheck profile/))

    vi.mocked(undoBatch).mockResolvedValue({} as never)
    vi.mocked(fetchFollowUps).mockResolvedValue(FOLLOW_UPS)
    const undo = screen.getByRole('button', { name: 'Undo' })
    undo.focus()
    fireEvent.click(undo)
    await waitFor(() => expect(polite()).toContain('Undone — 2030 H2 eligible pay is back to $55,000.00'))
    expect(document.activeElement?.textContent).toBe('Update ESPP eligible pay · 2030 H2: $55,000.00 → $58,750.00')
  })

  it('leaves a caret the user moved elsewhere while the write ran', async () => {
    vi.mocked(createProfileLogged).mockResolvedValue({ data: {} as never, batchId: 'pay-batch' })
    const { container } = render(
      <MemoryRouter>
        <ToastProvider>
          <input aria-label="Elsewhere" />
          <ReviewFollowUps eventId={4} label="FY32 Accelerated Focal" />
        </ToastProvider>
      </MemoryRouter>,
    )
    const add = await screen.findByRole('button', { name: /^Add paycheck profile/ })
    vi.mocked(fetchFollowUps).mockResolvedValue({ ...FOLLOW_UPS, paycheck: { ...PAYCHECK, exists: true } })
    add.focus()
    fireEvent.click(add)
    const elsewhere = within(container).getByRole('textbox', { name: 'Elsewhere' })
    elsewhere.focus()
    await within(strip()).findByText('Paycheck profile in place — Sam: $125,000 from Dec 1, 2030')
    expect(document.activeElement).toBe(elsewhere)
  })

  it('says a refused write in the server’s own sentence, beside the chips', async () => {
    vi.mocked(createProfileLogged).mockRejectedValue(new ApiError('A profile for Sam on 2030-12-01 already exists', 409))
    renderStrip()
    fireEvent.click(await screen.findByRole('button', { name: /^Add paycheck profile/ }))
    const refusal = await within(strip()).findByText('A profile for Sam on 2030-12-01 already exists')
    expect(refusal.closest('[role="alert"]')).toBeTruthy()
  })

  it('renders nothing once nothing is left to do', async () => {
    vi.mocked(fetchFollowUps).mockResolvedValue({ paycheck: null, espp_periods: [], tax_year: null })
    const { container } = renderStrip()
    await waitFor(() => expect(fetchFollowUps).toHaveBeenCalled())
    // Let the answer land before asserting the absence, or this would pass on the loading state.
    await act(async () => {})
    expect(container.querySelector('.comp-followups')).toBeNull()
    expect(container.textContent).toBe('')
  })

  it('says why the next steps could not load, under the strip’s heading, with a Retry', async () => {
    vi.mocked(fetchFollowUps).mockRejectedValue(new ApiError('Network error — is the server reachable?', 0))
    renderStrip()
    expect(
      await screen.findByText("Couldn't load the next steps — you're offline or the server is unreachable"),
    ).toBeTruthy()
    expect(within(strip()).getByRole('heading', { name: 'Next steps for FY32 Accelerated Focal' })).toBeTruthy()
    vi.mocked(fetchFollowUps).mockResolvedValue(FOLLOW_UPS)
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading the next steps' }))
    expect(await screen.findByRole('button', { name: /^Add paycheck profile/ })).toBeTruthy()
    expect(within(strip()).queryByRole('alert')).toBeNull()
  })

  it('keeps its frame when the read after a write fails: the caret lands on a Retry that brings the steps back', async () => {
    vi.mocked(createProfileLogged).mockResolvedValue({ data: {} as never, batchId: 'pay-batch' })
    renderStrip()
    const add = await screen.findByRole('button', { name: /^Add paycheck profile/ })
    vi.mocked(fetchFollowUps).mockRejectedValueOnce(new ApiError('Network error — is the server reachable?', 0))
    add.focus()
    fireEvent.click(add)

    // The write landed — its toast says so — and only the read of what is left failed: said in
    // the strip, under its heading, with the caret on the way back in rather than on <body>.
    const retry = await screen.findByRole('button', { name: 'Retry loading the next steps' })
    expect(polite()).toContain('Paycheck profile added')
    expect(within(strip()).getByRole('heading', { name: 'Next steps for FY32 Accelerated Focal' })).toBeTruthy()
    expect(within(strip()).getByRole('alert').textContent).toContain("Couldn't load the next steps")
    await waitFor(() => expect(document.activeElement).toBe(retry))

    // A Retry that fails again leaves the caret on it.
    vi.mocked(fetchFollowUps).mockRejectedValueOnce(new ApiError('Network error — is the server reachable?', 0))
    fireEvent.click(retry)
    await waitFor(() => expect(fetchFollowUps).toHaveBeenCalledTimes(3))
    await act(async () => {})
    expect(document.activeElement).toBe(retry)

    // One that lands brings the steps back, and the caret moves on to the step still left.
    vi.mocked(fetchFollowUps).mockResolvedValue({ ...FOLLOW_UPS, paycheck: { ...PAYCHECK, exists: true } })
    fireEvent.click(retry)
    const espp = await screen.findByRole('button', { name: /^Update ESPP eligible pay/ })
    await waitFor(() => expect(document.activeElement).toBe(espp))
    expect(screen.queryByRole('button', { name: 'Retry loading the next steps' })).toBeNull()
  })

  it('follows the review it is given, never showing one review’s steps under another’s name', async () => {
    const view = renderStrip()
    await screen.findByRole('heading', { name: 'Next steps for FY32 Accelerated Focal' })
    let answer!: (value: ReviewFollowUpsOut) => void
    vi.mocked(fetchFollowUps).mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    view.rerender(
      <MemoryRouter>
        <ToastProvider>
          <ReviewFollowUps eventId={5} label="FY33 Focal" />
        </ToastProvider>
      </MemoryRouter>,
    )
    expect(fetchFollowUps).toHaveBeenLastCalledWith(5)
    expect(screen.queryByRole('button', { name: /^Add paycheck profile/ })).toBeNull()
    answer({ paycheck: null, espp_periods: [], tax_year: 2031 })
    expect(await screen.findByRole('heading', { name: 'Next steps for FY33 Focal' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Review 2031 tax inputs' })).toBeTruthy()
  })
})
