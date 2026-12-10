import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import ToastProvider from '../components/ToastProvider'
import DetailPanelProvider from '../components/details/DetailPanelProvider'
import { clearSnapshots } from '../api/snapshotCache'
import { installRealisticFocus } from '../testing/realisticFocus'
import type { PaycheckBreakdownOut, PaycheckProfileListItem, PaycheckProfileOut } from '../types/api'
import PaycheckPage from './PaycheckPage'

vi.mock('../api/paycheck', () => ({
  fetchProfiles: vi.fn(),
  createProfile: vi.fn(),
  updateProfile: vi.fn(),
  deleteProfile: vi.fn(),
  fetchBreakdown: vi.fn(),
  previewPaycheck: vi.fn(),
}))
vi.mock('../api/household', () => ({ fetchHousehold: vi.fn() }))
vi.mock('../api/lifecycle', () => ({ undoBatch: vi.fn().mockResolvedValue({}) }))
// echarts never renders in jsdom (house law): a bare marker stands in for the flow chart.
vi.mock('../components/EChart', async () => {
  const { createElement } = await import('react')
  return { default: () => createElement('div', { 'data-testid': 'echart' }) }
})
import { createProfile, deleteProfile, fetchBreakdown, fetchProfiles, previewPaycheck, updateProfile } from '../api/paycheck'
import { fetchHousehold } from '../api/household'

// "Discard draft" in the Paycheck page's New profile form (2026-12-09 dialog polish spec §5). Every figure is
// INVENTED: the repository is public, and these tests need only two rows that differ.

const SPRING: PaycheckProfileListItem = {
  id: 21,
  person_id: 1,
  effective_date: '2031-03-01',
  annual_salary: '96000.00',
  pay_periods_per_year: 26,
  trad_401k_pct: '0.080000000',
  roth_401k_pct: '0.000000000',
  after_tax_401k_pct: '0.000000000',
  espp_pct: '0.050000000',
  withholding_pct: '0.250000000',
  dental_vision_per_check: '8.00',
  hsa_per_check: '40.00',
  hsa_coverage: 'self',
  match_rate_1: '1.000000000',
  match_band_1: '4000.00',
  match_rate_2: '0.000000000',
  match_band_2: '0.00',
  hsa_employer_annual: '500.00',
  hsa_employer_per_dependent: '0.00',
  hsa_dependents: 0,
  fed_withholding_pct: null,
  state_withholding_pct: null,
  notes: 'spring row',
  in_force: true,
}
const WINTER: PaycheckProfileListItem = {
  ...SPRING,
  id: 22,
  effective_date: '2030-01-01',
  annual_salary: '90000.00',
  notes: 'winter row',
  in_force: false,
}

function breakdownOf(profile: PaycheckProfileOut): PaycheckBreakdownOut {
  return {
    profile,
    gross: '3692.31', trad_401k: '295.38', dental_vision: '8.00', hsa: '40.00', taxable: '3348.93',
    withholding: '837.23', post_tax: '2511.70', roth_401k: '0.00', after_tax_401k: '0.00', espp: '184.62',
    net_pay: '2327.08', monthly_net: '5042.01', employer_match: '153.85', warnings: [], pace: [],
  }
}

// The Try it card's payload is the sandbox's own business (TryItPanel.test.tsx pins its figures): here its
// lines only have to be present, so one flat block of zeros stands in for all of them.
const ZERO_LINES = {
  gross: '0.00', trad_401k: '0.00', dental_vision: '0.00', hsa: '0.00', taxable: '0.00', withholding: '0.00',
  post_tax: '0.00', roth_401k: '0.00', after_tax_401k: '0.00', espp: '0.00', net_pay: '0.00', savings: '0.00',
}
function previewOf(profile: PaycheckProfileOut) {
  const block = { baseline: ZERO_LINES, scenario: ZERO_LINES, delta: ZERO_LINES }
  return { profile, per_check: block, monthly: block, annual: block, pace: { baseline: [], scenario: [] }, changed: [], warnings: [] }
}

function renderPage(entry = '/paycheck?section=profiles') {
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={[entry]}>
        <DetailPanelProvider>
          <PaycheckPage />
        </DetailPanelProvider>
      </MemoryRouter>
    </ToastProvider>,
  )
}

// Browser focus rules (2026-12-09 dialog surfaces, review decision I7): a parked form, or the page under a
// dialog, refuses the caret here as it does in a browser.
let restoreFocus: () => void = () => {}
beforeEach(() => {
  restoreFocus = installRealisticFocus()
  clearSnapshots()
  localStorage.clear()
  vi.mocked(fetchHousehold).mockResolvedValue({ people: [{ id: 1, name: 'Robin', is_primary: true }], marriage_date: null })
  vi.mocked(fetchProfiles).mockResolvedValue([SPRING, WINTER])
  vi.mocked(fetchBreakdown).mockResolvedValue(breakdownOf(SPRING))
  vi.mocked(deleteProfile).mockResolvedValue({ batchId: 'profile-batch' })
})
afterEach(() => {
  cleanup()
  restoreFocus()
  vi.clearAllMocks()
})

/** A browser's click focuses the button it lands on; jsdom's does not. */
const press = (button: HTMLElement) => {
  button.focus()
  fireEvent.click(button)
}
const slot = () => screen.getByRole('button', { name: /^\+ New profile/ })
const newProfile = () => screen.getByRole('dialog', { name: 'New profile' })
const discard = () => within(newProfile()).queryByRole('button', { name: 'Discard draft — new profile' })
const box = (label: string) => within(newProfile()).getByLabelText(label) as HTMLInputElement
const type = (label: string, value: string) => fireEvent.change(box(label), { target: { value } })

async function openNewProfile() {
  fireEvent.click(slot())
  // Whatever the opening sets off in a microtask (a reveal) lands before the test goes on.
  await act(async () => {})
}

describe('PaycheckPage — Discard draft in the New profile form', () => {
  it('shows after Close only with a draft; a press brings back the copy of the latest, the dialog open, the caret on the date', async () => {
    renderPage()
    await screen.findByRole('button', { name: 'Edit the profile effective Mar 1, 2031' })
    await openNewProfile()
    // The new profile opens as a copy of the latest, its date and note blank: no draft yet.
    expect(discard()).toBeNull()

    type('Effective date', '2031-09-01')
    type('Annual salary', '99500')
    type('Notes', 'a raise, maybe')
    const dialog = newProfile()
    const foot = dialog.querySelector('.form-inset-foot')!
    expect([...foot.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Add profile', 'Close', 'Discard draft — new profile',
    ])
    expect(slot().textContent).toBe('+ New profile · draft kept')

    press(discard()!)

    expect(box('Effective date').value).toBe('')
    expect(box('Notes').value).toBe('')
    // The latest row's salary again, in its blurred echo.
    expect(box('Annual salary').value).toBe('$96,000.00')
    expect(newProfile()).toBe(dialog)
    expect(document.activeElement).toBe(box('Effective date'))
    expect(discard()).toBeNull()
    expect(within(dialog).queryByText('Unsaved changes')).toBeNull()
    expect(slot().textContent).toBe('+ New profile')
    expect(createProfile).not.toHaveBeenCalled()
  })

  it("clears the form's refusal and its save's", async () => {
    vi.mocked(createProfile).mockRejectedValue(new ApiError('a profile already takes effect on 2031-03-01', 409))
    renderPage()
    await screen.findByRole('button', { name: 'Edit the profile effective Mar 1, 2031' })
    await openNewProfile()
    type('Notes', 'no date yet')
    fireEvent.click(within(newProfile()).getByRole('button', { name: 'Add profile' }))
    expect(within(newProfile()).getByRole('alert').textContent).toBe(
      'Effective date, annual salary and pay periods are required',
    )
    press(discard()!)
    expect(within(newProfile()).queryByRole('alert')).toBeNull()

    type('Effective date', '2031-03-01')
    fireEvent.click(within(newProfile()).getByRole('button', { name: 'Add profile' }))
    expect((await within(newProfile()).findByRole('alert')).textContent).toBe('a profile already takes effect on 2031-03-01')
    press(discard()!)
    expect(within(newProfile()).queryByRole('alert')).toBeNull()
    expect(box('Effective date').value).toBe('')
    expect(document.activeElement).toBe(box('Effective date'))
  })

  it('reads clean again after the latest row changed under a kept draft', async () => {
    vi.mocked(fetchProfiles).mockResolvedValueOnce([SPRING, WINTER]).mockResolvedValueOnce([WINTER])
    renderPage()
    await screen.findByRole('button', { name: 'Edit the profile effective Mar 1, 2031' })
    await openNewProfile()
    type('Notes', 'kept for later')
    fireEvent.click(within(newProfile()).getByRole('button', { name: 'Close the new profile form' }))

    // The latest row goes while the draft waits behind the slot.
    press(screen.getByRole('button', { name: 'Delete the profile effective Mar 1, 2031' }))
    await screen.findByText('Deleted the profile effective Mar 1, 2031')
    expect(slot().textContent).toBe('+ New profile · draft kept')

    await openNewProfile()
    press(discard()!)
    // The copy of the row that is latest now, and nothing left to discard or keep.
    expect(box('Annual salary').value).toBe('$90,000.00')
    expect(discard()).toBeNull()
    expect(slot().textContent).toBe('+ New profile')
  })

  it("throws an Apply's scenario away: a copy of the latest again, and the dialog's words say so", async () => {
    vi.mocked(previewPaycheck).mockResolvedValue(previewOf(SPRING))
    renderPage('/paycheck?whatif=trad_401k_pct%3A0.2')
    await screen.findByText('Payroll savings')
    fireEvent.click(screen.getByRole('button', { name: /^Save as profile effective / }))
    const dialog = await screen.findByRole('dialog', { name: 'New profile' })
    const subtitle = () => dialog.querySelector('.dialog-subtitle')?.textContent
    // The Apply's form holds the scenario tried, its date the first of next month: a draft from the start.
    expect(subtitle()).toBe('starts from the changes you tried')
    expect(box('Traditional 401(k) %').value).toBe('20%')
    expect(box('Effective date').value).toMatch(/^\d{4}-\d{2}-01$/)
    expect(slot().textContent).toBe('+ New profile · draft kept')

    press(discard()!)

    // The latest row's 8% again, no date, and the words name the copy, not the changes tried.
    expect(box('Traditional 401(k) %').value).toBe('8%')
    expect(box('Effective date').value).toBe('')
    expect(subtitle()).toBe('starts as a copy of the latest profile')
    expect(newProfile()).toBe(dialog)
    expect(document.activeElement).toBe(box('Effective date'))
    expect(discard()).toBeNull()
    expect(slot().textContent).toBe('+ New profile')
    expect(createProfile).not.toHaveBeenCalled()
  })

  it('leaves alone a landing held for the dialog: the edited row still lands on Close after a Discard', async () => {
    const CORRECTED: PaycheckProfileListItem = { ...WINTER, notes: 'winter row, corrected' }
    let reload!: () => void
    vi.mocked(fetchProfiles)
      .mockResolvedValueOnce([SPRING, WINTER])
      .mockReturnValueOnce(new Promise((resolve) => { reload = () => resolve([SPRING, CORRECTED]) }))
    vi.mocked(updateProfile).mockResolvedValue(CORRECTED)
    renderPage()
    press(await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2030' }))
    const edit = screen.getByRole('dialog', { name: 'Edit profile' })
    fireEvent.change(within(edit).getByLabelText('Notes'), { target: { value: 'winter row, corrected' } })
    press(within(edit).getByRole('button', { name: 'Save profile' }))
    // The edit is in and its dialog gone; the list's reload is still out.
    await act(async () => {})
    expect(screen.queryByRole('dialog')).toBeNull()

    // New profile, opened during the reload and typed in. The reload lands under it: the edited row's landing
    // is held for the dialog, which stays open over the typing (the save ends dirty, not saved).
    await openNewProfile()
    type('Effective date', '2031-09-01')
    await act(async () => { reload() })
    const winterRow = () => document.querySelector('[data-profile-id="22"]')!
    expect(newProfile()).toBeTruthy()
    expect(winterRow().hasAttribute('data-flash')).toBe(false)

    press(discard()!)
    expect(box('Effective date').value).toBe('')
    expect(discard()).toBeNull()
    fireEvent.click(within(newProfile()).getByRole('button', { name: 'Close the new profile form' }))

    // On Close the held landing plays, the Discard between: the edited row flashes.
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(winterRow().hasAttribute('data-flash')).toBe(true)
  })

  it('never shows during an edit', async () => {
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit the profile effective Mar 1, 2031' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit profile' })
    fireEvent.change(within(dialog).getByLabelText('Notes'), { target: { value: 'an edited note' } })
    expect(within(dialog).queryByRole('button', { name: /Discard draft/ })).toBeNull()
    expect(updateProfile).not.toHaveBeenCalled()
  })
})
