import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import type { FilingStatus, TaxStatusOptions } from '../../types/api'
import { expectInDocumentOrder } from '../../testing/domOrder'
import { installRealisticFocus } from '../../testing/realisticFocus'
import DetailPanelProvider from '../details/DetailPanelProvider'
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

type MenuProps = Parameters<typeof FilingStatusMenu>[0]

/** In the app's dialog layer, as TaxesPage renders it under App.tsx's DetailPanelProvider (2026-12-09
 *  dialog surfaces spec §4 #17). `update` re-renders with new props, as the page does when its save
 *  starts and ends. */
function mount(status: FilingStatus, props: Partial<MenuProps> = {}) {
  const onChange = vi.fn()
  let current: MenuProps = { year: 2024, status, disabled: false, onChange, ...props }
  const tree = () => (
    <DetailPanelProvider>
      <FilingStatusMenu {...current} />
    </DetailPanelProvider>
  )
  const view = render(tree())
  return {
    ...view,
    onChange,
    update: (next: Partial<MenuProps>) => {
      current = { ...current, ...next }
      view.rerender(tree())
    },
  }
}

const trigger = () => screen.getByRole('button', { name: 'Change…' }) as HTMLButtonElement
const dialog = () => screen.getByRole('dialog', { name: 'Filing status for 2024' })
const radio = (name: RegExp) => within(dialog()).getByRole('radio', { name }) as HTMLInputElement
const consequences = () =>
  Array.from(dialog().querySelectorAll('.filing-status-consequences li')).map((li) => li.textContent)
const backdrop = () => document.querySelector('.dialog-layer > .dialog-backdrop') as HTMLElement
/** The server's rules have landed: the loading line is gone. */
const rulesRead = () => waitFor(() => expect(dialog().textContent).not.toMatch(/Reading what/))

// Browser focus rules (dialog surfaces, review decision I7): nothing in the inert page takes the
// caret while the dialog is open, so a landing on Change… is real only after the dialog closed.
let restoreFocus: () => void = () => {}
beforeEach(() => {
  restoreFocus = installRealisticFocus()
  vi.mocked(fetchStatusOptions).mockResolvedValue(optionsFor('married_joint'))
})

afterEach(() => {
  cleanup()
  restoreFocus()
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

describe('Change… opens a dialog (2026-12-09 dialog surfaces spec §4 #17)', () => {
  it('opens a dialog of size m named for the year, with the caret on the year’s own status', async () => {
    mount('married_joint')
    expect(trigger().getAttribute('aria-haspopup')).toBe('dialog')
    expect(trigger().getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(trigger())
    expect(dialog().classList.contains('dialog-m')).toBe(true)
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    // The dialog is the surface now: no anchored popover in the scope row, and the page under it
    // (the trigger with it) is inert.
    expect(document.querySelector('.popover-surface')).toBeNull()
    expect(trigger().closest('[inert]')).not.toBeNull()
    const own = radio(/^Married filing jointly/)
    expect(own.checked).toBe(true)
    expect(own.closest('.dialog-body')).not.toBeNull()
    expect(document.activeElement).toBe(own)
    await rulesRead()
  })

  // 2026-12-09 dialog polish D33, replacing D6: a click outside closes it as Escape does. A choice is no
  // typed input — closing is how one declines it — so nothing asks, even with another status picked
  // (rendered without a ConfirmProvider: a question here would throw).
  it('closes on a click outside it, as on Keep, Escape and ×, each onto Change…, sending nothing (D33)', async () => {
    const { onChange } = mount('married_joint')
    fireEvent.click(trigger())
    await rulesRead()
    fireEvent.click(radio(/^Married filing separately/))
    fireEvent.pointerDown(backdrop())
    fireEvent.click(backdrop())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger())

    fireEvent.click(trigger())
    await rulesRead()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Keep Married filing jointly' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger())

    fireEvent.click(trigger())
    await rulesRead()
    fireEvent.keyDown(radio(/^Married filing jointly/), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger())

    fireEvent.click(trigger())
    await rulesRead()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger())
    expect(onChange).not.toHaveBeenCalled()
  })

  it('waits for the page’s answer, then closes onto Change… once the change went through', async () => {
    let answer: (accepted: boolean) => void = () => {}
    const onChange = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve
        }),
    )
    mount('married_joint', { onChange })
    fireEvent.click(trigger())
    await rulesRead()
    fireEvent.click(radio(/^Single/))
    const change = within(dialog()).getByRole('button', { name: 'Change to Single' })
    fireEvent.click(change)
    expect(onChange).toHaveBeenCalledWith('single', change)
    // The page asks about unsaved work and PATCHes; the dialog stays until it answers.
    expect(dialog()).toBeTruthy()
    await act(async () => answer(true))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger())
  })

  it('stays open, the choice kept, when the page answers that nothing changed', async () => {
    const onChange = vi.fn().mockResolvedValue(false)
    mount('married_joint', { onChange })
    fireEvent.click(trigger())
    await rulesRead()
    fireEvent.click(radio(/^Single/))
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Change to Single' }))
    await act(async () => {})
    expect(onChange).toHaveBeenCalledOnce()
    expect(dialog()).toBeTruthy()
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    expect(radio(/^Single/).checked).toBe(true)
  })

  it('holds while the page saves the status: the change busy and never disabled, × quiet, Escape claimed', async () => {
    const { update } = mount('married_joint')
    fireEvent.click(trigger())
    await rulesRead()
    fireEvent.click(radio(/^Single/))
    // The page's flags while its PATCH is out: saving, and the menu's confirm shut.
    update({ saving: true, disabled: true })
    const change = within(dialog()).getByRole('button', { name: 'Change to Single' })
    expect(change.getAttribute('aria-busy')).toBe('true')
    expect(change.getAttribute('aria-disabled')).toBe('true')
    expect(change.hasAttribute('disabled')).toBe(false)
    const close = within(dialog()).getByRole('button', { name: 'Close' })
    expect(close.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(close)
    expect(dialog()).toBeTruthy()
    // Claimed (defaultPrevented), and nothing closes.
    expect(fireEvent.keyDown(radio(/^Single/), { key: 'Escape' })).toBe(false)
    expect(dialog()).toBeTruthy()
  })

  it('stands Change to {status} and Keep {label} in the dialog’s foot, after the live region', async () => {
    mount('married_joint')
    fireEvent.click(trigger())
    await rulesRead()
    fireEvent.click(radio(/^Married filing separately/))
    const change = within(dialog()).getByRole('button', { name: 'Change to Married filing separately' })
    const keep = within(dialog()).getByRole('button', { name: 'Keep Married filing jointly' })
    const foot = change.closest('.dialog-foot')
    expect(foot?.classList.contains('filing-status-actions')).toBe(true)
    expect(foot?.closest('.dialog-body')).not.toBeNull()
    expect(foot?.contains(keep)).toBe(true)
    const live = dialog().querySelector('[aria-live="polite"]') as HTMLElement
    expect(live.querySelector('.filing-status-consequences')).not.toBeNull()
    expect(live.closest('.filing-status-dialog')).not.toBeNull()
    expectInDocumentOrder(radio(/^Single/), live, change, keep)
  })

  it('reads the rules under its loading line; a failed read’s Retry reads again, the caret kept in the dialog', async () => {
    vi.mocked(fetchStatusOptions).mockRejectedValueOnce(new ApiError('tax year 2024 not found', 404))
    mount('married_joint')
    fireEvent.click(trigger())
    const loading = within(dialog()).getByText('Reading what each status means for 2024…')
    expect(loading.closest('.filing-status-dialog')).not.toBeNull()
    const banner = await within(dialog()).findByRole('alert')
    expect(banner.textContent).toContain('tax year 2024 not found')
    expect(banner.closest('.filing-status-dialog')).not.toBeNull()

    const retry = within(banner).getByRole('button', { name: 'Retry' })
    act(() => retry.focus())
    fireEvent.click(retry)
    expect(vi.mocked(fetchStatusOptions)).toHaveBeenCalledTimes(2)
    // The Retry leaves with its banner: the caret moves to the checked radio, never to <body>.
    expect(within(dialog()).queryByRole('alert')).toBeNull()
    expect(document.activeElement).toBe(radio(/^Married filing jointly/))
    await rulesRead()
    fireEvent.click(radio(/^Single/))
    expect(consequences()).toEqual([
      'Alex’s inputs count on the return.',
      'Sam’s withholding leaves the Will I owe? card.',
      '2025’s prior-year safe harbor uses this year’s total tax.',
    ])
  })
})

// A refused change is said in the dialog (decision D22): the page's own banner beside the year is
// under the dialog's scrim, in the inert page. The dialog repeats the page's sentence only as the
// answer to a Change to … pressed in this opening. The sentences are invented.
describe('a refused change, said in the dialog (decision D22)', () => {
  /** The page's side of a press, as TaxesPage runs it: the save starts (its sentence cleared, the
   *  dialog held), then the change is refused in `sentence` and the answer is false. */
  function pageRefuses(update: (next: Partial<MenuProps>) => void, answer: () => void, sentence: string) {
    update({ saving: true, disabled: true, yearError: null })
    update({ saving: false, disabled: false, yearError: sentence })
    return act(async () => answer())
  }

  it('says the page’s sentence inside the dialog, above its foot, with the choice and the caret kept', async () => {
    let answer: (accepted: boolean) => void = () => {}
    const onChange = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve
        }),
    )
    const { update } = mount('married_joint', { onChange })
    fireEvent.click(trigger())
    await rulesRead()
    fireEvent.click(radio(/^Single/))
    const change = within(dialog()).getByRole('button', { name: 'Change to Single' })
    // Where a pointer press leaves the caret in a browser.
    act(() => change.focus())
    fireEvent.click(change)
    expect(within(dialog()).queryByRole('alert')).toBeNull()
    await pageRefuses(update, () => answer(false), 'filing_status is not settable')

    const banner = within(dialog()).getByRole('alert')
    expect(banner.textContent).toBe('filing_status is not settable')
    // Placed as the year dialog's refused-year banner: in the content, the last thing above the foot.
    expect(banner.closest('.filing-status-dialog')).not.toBeNull()
    expect(banner.nextElementSibling?.classList.contains('dialog-foot')).toBe(true)
    expect(dialog()).toBeTruthy()
    expect(radio(/^Single/).checked).toBe(true)
    expect(document.activeElement).toBe(change)
  })

  it('never shows a sentence that stood before the press — not on opening, not after a press the page never saved', async () => {
    // A declined discard question: the page answers false and leaves its sentence alone.
    const onChange = vi.fn().mockResolvedValue(false)
    mount('married_joint', { onChange, yearError: 'Couldn’t load tax year 2024: tax year unavailable' })
    fireEvent.click(trigger())
    await rulesRead()
    expect(within(dialog()).queryByRole('alert')).toBeNull()

    fireEvent.click(radio(/^Single/))
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Change to Single' }))
    await act(async () => {})
    expect(onChange).toHaveBeenCalledOnce()
    expect(within(dialog()).queryByRole('alert')).toBeNull()
  })

  it('says a sentence that replaces the standing one outright, with no clear between', async () => {
    let answer: (accepted: boolean) => void = () => {}
    const onChange = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve
        }),
    )
    const { update } = mount('married_joint', { onChange, yearError: 'Failed to refresh the totals' })
    fireEvent.click(trigger())
    await rulesRead()
    fireEvent.click(radio(/^Single/))
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Change to Single' }))
    expect(within(dialog()).queryByRole('alert')).toBeNull()
    // After the press the page's sentence goes straight from the standing one to another, never
    // through null: the new one is the answer.
    update({ yearError: 'filing_status is not settable' })
    await act(async () => answer(false))
    expect(within(dialog()).getByRole('alert').textContent).toBe('filing_status is not settable')
  })

  it('opens clean after a refusal, and says a second refusal in the same words again', async () => {
    let answer: (accepted: boolean) => void = () => {}
    const onChange = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve
        }),
    )
    const { update } = mount('married_joint', { onChange })
    const refused = 'Failed to set the filing status for 2024'
    const pressAndRefuse = async () => {
      fireEvent.click(radio(/^Single/))
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Change to Single' }))
      await pageRefuses(update, () => answer(false), refused)
    }

    fireEvent.click(trigger())
    await rulesRead()
    await pressAndRefuse()
    expect(within(dialog()).getByRole('alert').textContent).toBe(refused)
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Keep Married filing jointly' }))

    // The page still holds its sentence (its banner beside the year); a new opening starts clean.
    fireEvent.click(trigger())
    await rulesRead()
    expect(within(dialog()).queryByRole('alert')).toBeNull()
    // The same refusal again, word for word: it answers this press, so it is said.
    await pressAndRefuse()
    expect(within(dialog()).getByRole('alert').textContent).toBe(refused)
    // Escape puts it away with the dialog; the next opening is clean again.
    fireEvent.keyDown(radio(/^Single/), { key: 'Escape' })
    fireEvent.click(trigger())
    await rulesRead()
    expect(within(dialog()).queryByRole('alert')).toBeNull()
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
    // Disabled now, so the caret would be stranded on it: it moves to the year's own status. The move
    // is the passive effect of the answer's commit, which settled() can see before that effect runs.
    expect(radio(/^Single/).disabled).toBe(true)
    await waitFor(() => expect(document.activeElement).toBe(radio(/^Married filing jointly/)))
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
