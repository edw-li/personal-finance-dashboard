import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import type { FilingStatus, TaxStatusOptions } from '../../types/api'
import FilingStatusMenu from './FilingStatusMenu'

// The labels and the status list stay real; the one request this menu makes is stubbed.
vi.mock('../../api/taxes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/taxes')>()),
  fetchStatusOptions: vi.fn(),
}))
import { fetchStatusOptions } from '../../api/taxes'

const ALEX = { id: 1, name: 'Alex' }
const SAM = { id: 2, name: 'Sam' }

/** The server's rules for 2024 on a household of two (2026-09-23 spec §W8) — including whose
 *  withholding the Will I owe? card would count under each status (empty off the card's year). */
function optionsFor(current: FilingStatus, missingMfs = true, cardYear = true): TaxStatusOptions {
  return {
    year: 2024,
    current,
    options: [
      {
        status: 'single',
        label: 'Single',
        people: [ALEX],
        tables_missing: [],
        computable: true,
        withholding_people: cardYear ? [ALEX] : [],
      },
      {
        status: 'married_joint',
        label: 'Married filing jointly',
        people: [ALEX, SAM],
        tables_missing: [],
        computable: true,
        withholding_people: cardYear ? [ALEX, SAM] : [],
      },
      {
        status: 'married_separate',
        label: 'Married filing separately',
        people: [ALEX],
        tables_missing: missingMfs ? ['federal', 'state', 'capital_gains'] : [],
        computable: !missingMfs,
        withholding_people: cardYear ? [ALEX] : [],
      },
    ],
  }
}

function mount(
  status: FilingStatus,
  props: Partial<Parameters<typeof FilingStatusMenu>[0]> = {},
) {
  const onChange = vi.fn()
  const view = render(
    <FilingStatusMenu
      year={2024}
      status={status}
      disabled={false}
      onChange={onChange}
      {...props}
    />,
  )
  return { ...view, onChange }
}

const trigger = () => screen.getByRole('button', { name: 'Change…' }) as HTMLButtonElement
const dialog = () => screen.getByRole('dialog', { name: 'Filing status for 2024' })
const radio = (name: RegExp) => within(dialog()).getByRole('radio', { name }) as HTMLInputElement
const consequences = () =>
  Array.from(dialog().querySelectorAll('.filing-status-consequences li')).map((li) => li.textContent)

beforeEach(() => {
  vi.mocked(fetchStatusOptions).mockResolvedValue(optionsFor('married_joint'))
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('FilingStatusMenu (2026-09-23 spec §W8)', () => {
  it('reads as plain text with a Change… door, and spends no request until opened', () => {
    const { container } = mount('married_joint')
    expect(container.querySelector('.filing-status-menu')?.textContent).toBe(
      'Filing status: Married filing jointly · Change…',
    )
    expect(trigger().getAttribute('aria-haspopup')).toBe('dialog')
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(vi.mocked(fetchStatusOptions)).not.toHaveBeenCalled()
  })

  it('opens on the year’s own status and says nothing until another one is chosen', async () => {
    mount('married_joint')
    fireEvent.click(trigger())
    expect(vi.mocked(fetchStatusOptions)).toHaveBeenCalledWith(2024)
    expect(radio(/^Married filing jointly/).checked).toBe(true)
    expect(radio(/^Married filing jointly/).labels?.[0]?.textContent).toBe(
      'Married filing jointly (current)',
    )
    await waitFor(() => expect(dialog().textContent).not.toMatch(/Reading what/))
    expect(consequences()).toEqual([])
    const change = within(dialog()).getByRole('button', { name: 'Change to…' }) as HTMLButtonElement
    expect(change.getAttribute('aria-disabled') === 'true').toBe(true)
  })

  it('names what MFS would mean — whose inputs count, the missing tables, the partner leaving the card, next year’s safe harbor — and sends nothing until confirmed', async () => {
    const { onChange } = mount('married_joint')
    fireEvent.click(trigger())
    await waitFor(() => expect(dialog().textContent).not.toMatch(/Reading what/))
    fireEvent.click(radio(/^Married filing separately/))
    expect(consequences()).toEqual([
      'Alex’s inputs count on the return.',
      '2024 has no Married-filing-separately tables yet — the estimate, What-if and Will I owe? stay unavailable until you add or clone them in Tax tables.',
      'Sam’s withholding leaves the Will I owe? card.',
      '2025’s prior-year safe harbor uses this year’s total tax.',
    ])
    // Announced as it appears: the list lives in a polite live region that is always there.
    expect(dialog().querySelector('[aria-live="polite"] > .filing-status-consequences')).toBeTruthy()
    expect(onChange).not.toHaveBeenCalled()

    fireEvent.click(within(dialog()).getByRole('button', { name: 'Change to Married filing separately' }))
    expect(onChange).toHaveBeenCalledWith('married_separate', expect.any(HTMLButtonElement))
    // Handed to the page, which asks about unsaved work and PATCHes; the dialog is done.
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('says the partner joins the card when a single year becomes joint', async () => {
    vi.mocked(fetchStatusOptions).mockResolvedValue(optionsFor('single'))
    mount('single')
    fireEvent.click(trigger())
    await waitFor(() => expect(dialog().textContent).not.toMatch(/Reading what/))
    fireEvent.click(radio(/^Married filing jointly/))
    expect(consequences()).toEqual([
      'Alex’s and Sam’s inputs count on the return.',
      'Sam’s withholding joins the Will I owe? card.',
      '2025’s prior-year safe harbor uses this year’s total tax.',
    ])
  })

  it('leaves the withholding card out of a year it does not answer for', async () => {
    // The server counts nobody's withholding off the card's year.
    vi.mocked(fetchStatusOptions).mockResolvedValue(optionsFor('married_joint', false, false))
    mount('married_joint')
    fireEvent.click(trigger())
    await waitFor(() => expect(dialog().textContent).not.toMatch(/Reading what/))
    fireEvent.click(radio(/^Single/))
    expect(consequences()).toEqual([
      'Alex’s inputs count on the return.',
      '2025’s prior-year safe harbor uses this year’s total tax.',
    ])
  })

  it('names only what the server says moves — the dialog holds no rule of its own (code-quality M3)', async () => {
    // A server whose card counted Sam on every status: nobody moves, so nothing is said —
    // where the old browser-side rule would still have announced "Sam's withholding leaves".
    const everywhere = optionsFor('married_joint', false)
    everywhere.options = everywhere.options.map((option) => ({ ...option, withholding_people: [ALEX, SAM] }))
    vi.mocked(fetchStatusOptions).mockResolvedValue(everywhere)
    mount('married_joint')
    fireEvent.click(trigger())
    await waitFor(() => expect(dialog().textContent).not.toMatch(/Reading what/))
    fireEvent.click(radio(/^Single/))
    expect(consequences()).toEqual([
      'Alex’s inputs count on the return.',
      '2025’s prior-year safe harbor uses this year’s total tax.',
    ])
  })

  it('single ↔ MFS moves nobody on or off the card', async () => {
    vi.mocked(fetchStatusOptions).mockResolvedValue(optionsFor('single', false))
    mount('single')
    fireEvent.click(trigger())
    await waitFor(() => expect(dialog().textContent).not.toMatch(/Reading what/))
    fireEvent.click(radio(/^Married filing separately/))
    expect(consequences()).toEqual([
      'Alex’s inputs count on the return.',
      '2025’s prior-year safe harbor uses this year’s total tax.',
    ])
  })

  it('Keep and Escape close without sending anything', async () => {
    const { onChange } = mount('married_joint')
    fireEvent.click(trigger())
    fireEvent.click(radio(/^Single/))
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Keep Married filing jointly' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(trigger())
    // A reopened dialog starts on the year's own status again, not on the abandoned choice.
    expect(radio(/^Married filing jointly/).checked).toBe(true)
    fireEvent.keyDown(radio(/^Married filing jointly/), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(onChange).not.toHaveBeenCalled()
  })

  it('a failed read still lets the change through, with the reason and a retry', async () => {
    vi.mocked(fetchStatusOptions).mockRejectedValueOnce(new ApiError('tax year 2024 not found', 404))
    const { onChange } = mount('married_joint')
    fireEvent.click(trigger())
    expect(await within(dialog()).findByText(/tax year 2024 not found/)).toBeTruthy()
    fireEvent.click(radio(/^Single/))
    // The consequences are the server's; without them the dialog says less, never something else.
    expect(consequences()).toEqual([])
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Change to Single' }))
    expect(onChange).toHaveBeenCalledWith('single', expect.any(HTMLButtonElement))
  })

  it('holds the change while the page is busy with the year', async () => {
    mount('married_joint', { disabled: true })
    fireEvent.click(trigger())
    await waitFor(() => expect(dialog().textContent).not.toMatch(/Reading what/))
    fireEvent.click(radio(/^Single/))
    const change = within(dialog()).getByRole('button', { name: 'Change to Single' }) as HTMLButtonElement
    expect(change.getAttribute('aria-disabled') === 'true').toBe(true)
  })
})

// 2024 for a household married on Dec 31 of it (2026-12-07 spec §5): the server refuses Single, in
// its own words. The date is invented.
const SINGLE_REFUSED =
  "Single isn't available for 2024: you were married on Dec 31 (marriage date March 3, 2024)."

function marriedOptions(current: FilingStatus): TaxStatusOptions {
  const rules = optionsFor(current, false)
  return {
    ...rules,
    married_at_year_end: true,
    married_basis: 'marriage_date',
    options: rules.options.map((option) =>
      option.status === 'single'
        ? { ...option, available: false, unavailable_reason: SINGLE_REFUSED }
        : { ...option, available: true, unavailable_reason: null },
    ),
  }
}

describe('FilingStatusMenu — statuses the year cannot use (2026-12-07 spec §5)', () => {
  const settled = () => waitFor(() => expect(dialog().textContent).not.toMatch(/Reading what/))

  it('renders a refused status as a disabled radio with the server’s reason under it', async () => {
    vi.mocked(fetchStatusOptions).mockResolvedValue(marriedOptions('married_joint'))
    mount('married_joint')
    fireEvent.click(trigger())
    await settled()
    const single = radio(/^Single/)
    expect(single.disabled).toBe(true)
    // The reason sits under the option, and is the radio's description for a reader.
    const reason = document.getElementById(single.getAttribute('aria-describedby') ?? '')
    expect(reason?.textContent).toBe(SINGLE_REFUSED)
    expect(within(dialog()).getByText(SINGLE_REFUSED)).toBe(reason)
    expect(radio(/^Married filing jointly/).disabled).toBe(false)
    expect(radio(/^Married filing separately/).disabled).toBe(false)
    // The year's own status is usable, so there is nothing to warn about.
    expect(dialog().querySelector('.filing-status-warning')).toBeNull()
  })

  it('warns when the year’s own status is one it cannot use, and still lets it change', async () => {
    vi.mocked(fetchStatusOptions).mockResolvedValue(marriedOptions('single'))
    const { onChange } = mount('single')
    fireEvent.click(trigger())
    await settled()
    // Announced as it arrives: the warning lives in the dialog's polite live region.
    const warning = dialog().querySelector('[aria-live="polite"] > .filing-status-warning')
    expect(warning?.textContent).toBe(SINGLE_REFUSED)
    // Stored before the marriage date was entered: the radio stays reachable — the caret is on
    // it — and the warning is what describes it.
    const single = radio(/^Single/)
    expect(single.disabled).toBe(false)
    expect(single.checked).toBe(true)
    expect(single.getAttribute('aria-describedby')).toBe(warning?.id)
    fireEvent.click(radio(/^Married filing jointly/))
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Change to Married filing jointly' }))
    expect(onChange).toHaveBeenCalledWith('married_joint', expect.any(HTMLButtonElement))
  })

  it('drops a choice the arriving rules refuse, back to the year’s own status', async () => {
    let answer: (rules: TaxStatusOptions) => void = () => {}
    vi.mocked(fetchStatusOptions).mockReturnValue(
      new Promise<TaxStatusOptions>((resolve) => {
        answer = resolve
      }),
    )
    mount('married_joint')
    fireEvent.click(trigger())
    // Chosen while the rules were still on their way.
    fireEvent.click(radio(/^Single/))
    expect(radio(/^Single/).checked).toBe(true)
    answer(marriedOptions('married_joint'))
    await settled()
    // A disabled radio is never the checked one, and the PATCH would only 422.
    expect(radio(/^Single/).checked).toBe(false)
    expect(radio(/^Married filing jointly/).checked).toBe(true)
    const change = within(dialog()).getByRole('button', { name: 'Change to…' })
    expect(change.getAttribute('aria-disabled')).toBe('true')
  })

  it('moves the caret off a choice the arriving rules disable, onto the radio checked now (review nit)', async () => {
    let answer: (rules: TaxStatusOptions) => void = () => {}
    vi.mocked(fetchStatusOptions).mockReturnValue(
      new Promise<TaxStatusOptions>((resolve) => {
        answer = resolve
      }),
    )
    mount('married_joint')
    fireEvent.click(trigger())
    // Chosen from the keyboard's position while the rules were on their way: the caret is on it.
    act(() => radio(/^Single/).focus())
    fireEvent.click(radio(/^Single/))
    answer(marriedOptions('married_joint'))
    await settled()
    // Disabled now, so the caret would be stranded on it: it moves to the year's own status.
    expect(radio(/^Single/).disabled).toBe(true)
    expect(document.activeElement).toBe(radio(/^Married filing jointly/))
  })

  it('leaves the caret where it is when it was not on the choice the rules disable', async () => {
    let answer: (rules: TaxStatusOptions) => void = () => {}
    vi.mocked(fetchStatusOptions).mockReturnValue(
      new Promise<TaxStatusOptions>((resolve) => {
        answer = resolve
      }),
    )
    mount('married_joint')
    fireEvent.click(trigger())
    fireEvent.click(radio(/^Single/))
    const keep = within(dialog()).getByRole('button', { name: 'Keep Married filing jointly' })
    act(() => keep.focus())
    answer(marriedOptions('married_joint'))
    await settled()
    expect(radio(/^Married filing jointly/).checked).toBe(true)
    expect(document.activeElement).toBe(keep)
  })

  it('treats an older payload without the rule as every status available', async () => {
    mount('married_joint')
    fireEvent.click(trigger())
    await settled()
    for (const name of [/^Single/, /^Married filing jointly/, /^Married filing separately/]) {
      expect(radio(name).disabled).toBe(false)
      expect(radio(name).getAttribute('aria-describedby')).toBeNull()
    }
    expect(dialog().querySelector('.filing-status-reason, .filing-status-warning')).toBeNull()
  })
})
