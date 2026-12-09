import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import type { Logged } from '../../api/client'
import type { FilingStatus, StatusFigure, TaxBracketsOut } from '../../types/api'
import StatusFiguresCard from './StatusFiguresCard'

// The labels stay real; the figures PUT and the Undo's re-read are stubbed (BracketsEditor.test's
// posture), and so is the activity log's undo (TaxesPage.test's).
vi.mock('../../api/taxes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/taxes')>()),
  putStatusFigures: vi.fn(),
  fetchTaxBrackets: vi.fn(),
}))
vi.mock('../../api/lifecycle', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/lifecycle')>()),
  undoBatch: vi.fn(),
}))
// Toasts are an ambient layer (a NOOP outside the provider): spied here, so a test can read what
// a save said and press the Undo it offered.
const toast = vi.hoisted(() => ({ success: vi.fn(), info: vi.fn(), error: vi.fn() }))
vi.mock('../ToastProvider', () => ({ useToast: () => toast }))
import { fetchTaxBrackets, putStatusFigures } from '../../api/taxes'
import { undoBatch } from '../../api/lifecycle'

// Statutory-style round figures, in STATUS_FIGURE_KEYS order: a stored federal deduction (last
// year's behind it), an empty state deduction last year's return can fill, and empty credits with
// nothing to offer.
function figures(): StatusFigure[] {
  return [
    { key: 'standard_deduction', label: 'Standard deduction', value: '29200.0000', last_year: '28000.0000' },
    { key: 'state_standard_deduction', label: 'State standard deduction', value: null, last_year: '11000.0000' },
    { key: 'state_exemption_credits', label: 'State exemption credits', value: null, last_year: null },
  ]
}

/** 2026 married-joint as the PUT and the Undo's re-read answer it, with some figures moved. */
function payload(moved: Partial<Record<string, string | null>> = {}): TaxBracketsOut {
  return {
    year: 2026,
    filing_status: 'married_joint',
    statuses_with_rows: ['single', 'married_joint'],
    jurisdictions: {},
    people: [],
    per_person: [],
    married_at_year_end: true,
    figures: figures().map((figure) =>
      figure.key in moved ? { ...figure, value: moved[figure.key] ?? null } : figure,
    ),
  }
}

type CardProps = Parameters<typeof StatusFiguresCard>[0]

/** The editor's half, in miniature: it holds the payload's figures and adopts every answer the
 *  card hands up — a save's echo, an Undo's re-read — as BracketsEditor's adoptFigures does. */
function Harness({ initial, onSaved, ...rest }: Omit<CardProps, 'figures'> & { initial: StatusFigure[] }) {
  const [current, setCurrent] = useState(initial)
  return (
    <StatusFiguresCard
      {...rest}
      figures={current}
      onSaved={(echo) => {
        setCurrent(echo.figures)
        onSaved(echo)
      }}
    />
  )
}

function mount(props: Partial<Omit<CardProps, 'figures'> & { initial: StatusFigure[] }> = {}) {
  const handlers = {
    // The editor's single flight, free: every claim granted (the editor's own tests refuse some).
    onSavingChange: vi.fn<(saving: boolean) => boolean>(() => true),
    onDirtyChange: vi.fn(),
    onSaved: vi.fn(),
  }
  const view = render(
    <Harness initial={figures()} year={2026} status="married_joint" busy={false} {...handlers} {...props} />,
  )
  return { ...view, ...handlers }
}

const box = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const saveButton = () =>
  screen.getByRole('button', { name: 'Save Married filing jointly deductions & credits' }) as HTMLButtonElement
/** What the status line beside Save says ("Saved ✓", "Unsaved changes"), or '' when it says nothing. */
const saveStatus = () => (saveButton().parentElement as HTMLElement).querySelector('.save-status')?.textContent ?? ''
/** A PUT that answers when the test says so, for what happens while it is out. */
function deferredSave() {
  let settle: (answer: Logged<TaxBracketsOut>) => void = () => {}
  vi.mocked(putStatusFigures).mockReturnValueOnce(
    new Promise<Logged<TaxBracketsOut>>((resolve) => {
      settle = resolve
    }),
  )
  return (answer: Logged<TaxBracketsOut>) => act(async () => settle(answer))
}
/** Presses the Undo the latest success toast offered — the provider's job, done by hand. */
const pressUndo = () => {
  const options = toast.success.mock.lastCall?.[1] as { action: { onAction: () => Promise<unknown> } }
  return options.action.onAction()
}

beforeEach(() => {
  vi.mocked(putStatusFigures).mockResolvedValue({ data: payload(), batchId: 'batch-1' })
  vi.mocked(fetchTaxBrackets).mockResolvedValue(payload())
  vi.mocked(undoBatch).mockResolvedValue({} as never)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('StatusFiguresCard (2026-12-07 spec §10.2)', () => {
  // A sub-card of its own (2026-12-08 tax-tables redesign spec §2.5): the heading stays "Deductions &
  // credits", and the status it is for is named beside it rather than in it.
  it('names its status beside the heading, outside it', () => {
    mount()
    const heading = screen.getByRole('heading', { level: 3, name: 'Deductions & credits' })
    expect(heading.closest('form')?.classList.contains('status-figures')).toBe(true)
    expect(heading.parentElement?.querySelector('.status-figures-for')?.textContent).toBe('Married filing jointly')
    expect(heading.closest('form')?.querySelector('.tax-input-grid')?.classList.contains('status-figures-grid')).toBe(true)
    // The form grammar's sub-card (2026-12-08 input pages redesign spec §1): its frame, head, title
    // and pill — and no `.tax-section`, whose margin would fight the sub-card's from a later sheet.
    const card = heading.closest('form') as HTMLElement
    expect(card.classList.contains('form-subcard')).toBe(true)
    expect(card.classList.contains('tax-section')).toBe(false)
    expect(heading.classList.contains('form-subcard-title')).toBe(true)
    expect(heading.parentElement?.classList.contains('form-subcard-head')).toBe(true)
    expect(heading.parentElement?.querySelector('.status-figures-for')?.classList.contains('form-pill')).toBe(true)
  })

  it('shows the stored figures, and offers last year’s only to an empty box', () => {
    mount()
    expect(screen.getByText('Deductions & credits')).toBeTruthy()
    // A stored figure reads as money while its box is not being edited (AmountInput's echo).
    expect(box('Standard deduction').value).toBe('$29,200.00')
    expect(box('State standard deduction').value).toBe('')
    expect(box('State exemption credits').value).toBe('')
    // The chip is for an EMPTY box whose figure last year (same status) is known — never over a
    // stored figure, never without one to offer.
    expect(screen.getByText("last year's $11,000.00")).toBeTruthy()
    expect(screen.queryByText("last year's $28,000.00")).toBeNull()
    expect(screen.queryByRole('button', { name: 'Apply suggestion for State exemption credits' })).toBeNull()
  })

  it('fills a box only when its chip is pressed, and hands it the chip’s focus', () => {
    const { onDirtyChange } = mount()
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    const apply = screen.getByRole('button', { name: 'Apply suggestion for State standard deduction' })
    act(() => apply.focus())
    fireEvent.click(apply)
    // The box is no longer empty: the offer has been taken, and goes — and the focus its Apply
    // held moves to the box it filled rather than falling to the page (review M4). Focused, the
    // box shows the figure raw, ready to be typed over or kept.
    expect(document.activeElement).toBe(box('State standard deduction'))
    expect(box('State standard deduction').value).toBe('11000.0000')
    expect(screen.queryByText("last year's $11,000.00")).toBeNull()
    // Filled, not saved: unsaved work for the page's discard gate, and no request yet.
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    expect(vi.mocked(putStatusFigures)).not.toHaveBeenCalled()
  })

  it('saves only what moved — canonical, blank as a deletion — and tells the editor', async () => {
    const echo = payload({ standard_deduction: null, state_exemption_credits: '1250.0000' })
    vi.mocked(putStatusFigures).mockResolvedValueOnce({ data: echo, batchId: 'batch-1' })
    const { onSaved, onSavingChange, onDirtyChange } = mount()
    fireEvent.change(box('Standard deduction'), { target: { value: '' } })
    fireEvent.change(box('State exemption credits'), { target: { value: '$1,250' } })
    fireEvent.click(saveButton())
    // The two boxes that moved, and only those: an untouched box is never sent — blank, it would
    // DELETE a figure nobody looked at.
    expect(vi.mocked(putStatusFigures)).toHaveBeenCalledWith(2026, {
      filing_status: 'married_joint',
      figures: { standard_deduction: null, state_exemption_credits: '1250' },
    })
    // The editor's single flight is held for exactly the request.
    expect(onSavingChange).toHaveBeenCalledWith(true)
    await waitFor(() => expect(onSavingChange).toHaveBeenLastCalledWith(false))
    expect(onSaved).toHaveBeenCalledWith(echo)
    // The echo is what is stored now (4dp): the boxes show it and nothing is left to save.
    expect(box('State exemption credits').value).toBe('$1,250.00')
    expect(box('Standard deduction').value).toBe('')
    expect(within(saveButton().parentElement as HTMLElement).getByRole('status').textContent).toContain('Saved')
    // Reported from an effect, which may run a beat after the render the line above saw.
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))
  })

  it('reads another spelling of the stored figure as no change (review M2)', () => {
    const { onDirtyChange } = mount()
    // The server would store 29200.0000 for each: the same figure, so nothing to save or lose.
    for (const text of ['29200', '$29,200.00', '29200.00', '=29000+200']) {
      fireEvent.change(box('Standard deduction'), { target: { value: text } })
      expect(saveButton().getAttribute('aria-disabled')).toBe('true')
      expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    }
    fireEvent.click(saveButton())
    expect(vi.mocked(putStatusFigures)).not.toHaveBeenCalled()
    // A figure that moved is still a change.
    fireEvent.change(box('Standard deduction'), { target: { value: '29500' } })
    expect(saveButton().getAttribute('aria-disabled')).not.toBe('true')
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  })

  it('reads clean after a save whose box was reformatted while the request was out (review M2)', async () => {
    const answer = deferredSave()
    const { onDirtyChange } = mount()
    const credits = box('State exemption credits')
    act(() => credits.focus())
    fireEvent.change(credits, { target: { value: '$1,250' } })
    // Saved from the box itself (the entry scope's Ctrl+Enter), which keeps the focus…
    fireEvent.keyDown(credits, { key: 'Enter', ctrlKey: true })
    expect(vi.mocked(putStatusFigures)).toHaveBeenCalledWith(2026, {
      filing_status: 'married_joint',
      figures: { state_exemption_credits: '1250' },
    })
    // …until it is left while the request is out, and the blur rewrites "$1,250" as "1250": the
    // figure that was sent, in another spelling — not new work.
    act(() => credits.blur())
    await answer({ data: payload({ state_exemption_credits: '1250.0000' }), batchId: 'batch-1' })
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    expect(credits.value).toBe('$1,250.00')
    expect(saveStatus()).toContain('Saved')
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))
  })

  it('keeps a figure typed over while its save was out, as work still to save', async () => {
    const answer = deferredSave()
    const { onDirtyChange } = mount()
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    fireEvent.click(saveButton())
    // Typing goes on while the card's own save is out; this is newer than what was sent.
    fireEvent.change(box('State exemption credits'), { target: { value: '175' } })
    await answer({ data: payload({ state_exemption_credits: '150.0000' }), batchId: 'batch-1' })
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    // The echo never overwrites it: the box keeps 175 and still has it to save.
    expect(box('State exemption credits').value).toBe('$175.00')
    expect(saveStatus()).toBe('Unsaved changes')
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true))
  })

  it('shows a stored zero as a figure, with nothing offered over it (spec review minor 4)', () => {
    mount({
      initial: figures().map((figure) =>
        figure.key === 'state_standard_deduction' ? { ...figure, value: '0.0000' } : figure,
      ),
    })
    // Zero is stored, not missing: the box reads $0.00 and last year's figure is not offered.
    expect(box('State standard deduction').value).toBe('$0.00')
    expect(screen.queryByRole('button', { name: 'Apply suggestion for State standard deduction' })).toBeNull()
    expect(screen.queryByText("last year's $11,000.00")).toBeNull()
  })

  it('offers Undo for the change batch, and restores through a re-read of the status', async () => {
    vi.mocked(putStatusFigures).mockResolvedValueOnce({
      data: payload({ state_exemption_credits: '150.0000' }),
      batchId: 'batch-1',
    })
    const { onSaved } = mount()
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    fireEvent.click(saveButton())
    // The change log's own words; the batch is what Undo reverts.
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Changed 2026 Married filing jointly deductions & credits', {
        action: { label: 'Undo', onAction: expect.any(Function) },
      }),
    )
    expect(box('State exemption credits').value).toBe('$150.00')

    vi.mocked(fetchTaxBrackets).mockResolvedValueOnce(payload())
    await act(async () => {
      expect(await pressUndo()).toBe(true)
    })
    expect(vi.mocked(undoBatch)).toHaveBeenCalledWith('batch-1')
    // The status' own payload, re-read: the Undo's truth is the server's, not a local rewind.
    expect(vi.mocked(fetchTaxBrackets)).toHaveBeenCalledWith(2026, 'married_joint')
    expect(onSaved).toHaveBeenLastCalledWith(payload())
    expect(box('State exemption credits').value).toBe('')
    expect(toast.success).toHaveBeenLastCalledWith('Restored the 2026 Married filing jointly deductions & credits.')
  })

  it('says the Undo happened when only the refresh after it failed', async () => {
    const { onSavingChange } = mount()
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    fireEvent.click(saveButton())
    await waitFor(() => expect(toast.success).toHaveBeenCalled())

    vi.mocked(fetchTaxBrackets).mockRejectedValueOnce(new ApiError('offline', 0))
    await act(async () => {
      await expect(pressUndo()).rejects.toThrow(
        'The 2026 Married filing jointly deductions & credits were restored, but their refresh failed. Reload the year to see them.',
      )
    })
    // A failed Undo still hands the editor's single flight back.
    expect(onSavingChange).toHaveBeenLastCalledWith(false)
    // A refused Undo is the toast's to report (the provider shows the rejection's own sentence).
    vi.mocked(undoBatch).mockRejectedValueOnce(new ApiError('already undone', 409))
    await act(async () => {
      await expect(pressUndo()).rejects.toThrow('already undone')
    })
  })

  it('claims the editor’s single flight for an Undo, and waits while another write holds it (review M3)', async () => {
    const { onSavingChange } = mount()
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    fireEvent.click(saveButton())
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    await waitFor(() => expect(onSavingChange).toHaveBeenLastCalledWith(false))

    // Another write, or a tab load, holds the flight: the press is refused — false keeps the Undo
    // on the toast for a later press — and nothing is reverted under that write.
    onSavingChange.mockReturnValueOnce(false)
    await act(async () => {
      expect(await pressUndo()).toBe(false)
    })
    expect(vi.mocked(undoBatch)).not.toHaveBeenCalled()

    // Pressed again with the flight free: held from before the revert until after the re-read.
    let reverted: () => void = () => {}
    vi.mocked(undoBatch).mockReturnValueOnce(
      new Promise((resolve) => {
        reverted = () => resolve({} as never)
      }),
    )
    let undone: Promise<unknown> = Promise.resolve()
    act(() => {
      undone = pressUndo()
    })
    expect(onSavingChange).toHaveBeenLastCalledWith(true)
    expect(vi.mocked(undoBatch)).toHaveBeenCalledWith('batch-1')
    await act(async () => {
      reverted()
      expect(await undone).toBe(true)
    })
    expect(vi.mocked(fetchTaxBrackets)).toHaveBeenCalledWith(2026, 'married_joint')
    expect(onSavingChange).toHaveBeenLastCalledWith(false)
  })

  it('offers no Undo when the save recorded no change', async () => {
    vi.mocked(putStatusFigures).mockResolvedValueOnce({ data: payload(), batchId: null })
    mount()
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    fireEvent.click(saveButton())
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Changed 2026 Married filing jointly deductions & credits', undefined),
    )
  })

  it('refuses a non-number and a negative before any request, in the Inputs form’s words', () => {
    mount()
    fireEvent.change(box('State standard deduction'), { target: { value: 'lots' } })
    fireEvent.change(box('State exemption credits'), { target: { value: '-150' } })
    fireEvent.click(saveButton())
    expect(vi.mocked(putStatusFigures)).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toBe(
      'Enter a number for: State standard deduction · Enter zero or more for: State exemption credits',
    )
    // The sentence described the boxes as they were; the next keystroke may be the fix.
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('marks a negative box invalid as it is typed, as it does a non-number (review M5)', () => {
    mount()
    const credits = box('State exemption credits')
    fireEvent.change(credits, { target: { value: '-150' } })
    expect(credits.classList.contains('invalid')).toBe(true)
    expect(credits.getAttribute('aria-invalid')).toBe('true')
    fireEvent.change(box('State standard deduction'), { target: { value: 'lots' } })
    expect(box('State standard deduction').classList.contains('invalid')).toBe(true)
    expect(box('State standard deduction').getAttribute('aria-invalid')).toBe('true')
    // Zero is a figure.
    fireEvent.change(credits, { target: { value: '0' } })
    expect(credits.classList.contains('invalid')).toBe(false)
    expect(credits.getAttribute('aria-invalid')).toBeNull()
  })

  it('renders a server 422 verbatim beside Save', async () => {
    vi.mocked(putStatusFigures).mockRejectedValueOnce(
      new ApiError('standard_deduction: |value| must be below 10^10', 422),
    )
    const { onSavingChange } = mount()
    // Past the money bound, which only the server checks.
    fireEvent.change(box('Standard deduction'), { target: { value: '99999999999' } })
    fireEvent.click(saveButton())
    expect((await screen.findByRole('alert')).textContent).toBe('standard_deduction: |value| must be below 10^10')
    expect(onSavingChange).toHaveBeenLastCalledWith(false)
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('leaves nothing unsaved behind when it goes', () => {
    const { onDirtyChange, unmount } = mount()
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    // A tab switch remounts the card: the editor must not keep counting work that is gone.
    unmount()
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('follows a newer payload in the boxes nobody typed in, and keeps the typed ones', () => {
    const props = {
      year: 2026,
      status: 'married_joint' as const,
      busy: false,
      onSavingChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onSaved: vi.fn(),
    }
    const { rerender } = render(<StatusFiguresCard {...props} figures={figures()} />)
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    // A clone, or an Undo's re-read, lands under the typing.
    const newer = figures().map((figure) => ({
      ...figure,
      value: figure.key === 'standard_deduction' ? '29500.0000' : '9000.0000',
    }))
    rerender(<StatusFiguresCard {...props} figures={newer} />)
    expect(box('Standard deduction').value).toBe('$29,500.00')
    expect(box('State standard deduction').value).toBe('$9,000.00')
    // Typed work is never overwritten by a payload that arrives under it.
    expect(box('State exemption credits').value).toBe('$150.00')
  })

  it('holds Save while the editor is busy with another write', () => {
    mount({ busy: true })
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    expect(saveButton().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(saveButton())
    expect(vi.mocked(putStatusFigures)).not.toHaveBeenCalled()
  })

  it('sends nothing on a refused claim, and releases no flight it was not granted', async () => {
    const { onSavingChange } = mount()
    // Another write holds the editor's flight — under the figures' own key, it may be the Undo's.
    onSavingChange.mockReturnValueOnce(false)
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    fireEvent.click(saveButton())
    await act(async () => {})
    expect(vi.mocked(putStatusFigures)).not.toHaveBeenCalled()
    // The one call is the refused claim: no release that would clear the holder's.
    expect(onSavingChange.mock.calls).toEqual([[true]])
    // Nothing was saved and nothing failed: the figure is still there to save.
    expect(saveStatus()).toBe('Unsaved changes')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('takes no input while a tab load is out, but keeps taking it while a write is (review M1)', () => {
    const form = () => saveButton().closest('form') as HTMLFormElement
    // The load's payload replaces the card, boxes and all: anything typed now would vanish.
    const loading = mount({ busy: true, loading: true })
    expect(form().hasAttribute('inert')).toBe(true)
    expect(form().getAttribute('aria-busy')).toBe('true')
    expect(saveButton().getAttribute('aria-disabled')).toBe('true')
    loading.unmount()
    // A write in flight — this card's own save among them — leaves the boxes open: the echo keeps
    // what was typed meanwhile.
    mount({ busy: true })
    expect(form().hasAttribute('inert')).toBe(false)
    expect(form().hasAttribute('aria-busy')).toBe(false)
  })
})

describe('StatusFiguresCard — what a clone did to the figures (2026-12-07 spec §10.3)', () => {
  it.each<[FilingStatus, 'verbatim_ok' | 'review', string]>([
    ['married_separate', 'verbatim_ok', "Deductions & credits copied from Single — separate returns use Single's figures."],
    ['married_joint', 'review', "Deductions & credits copied from Single — check them: joint figures are normally twice Single's."],
    ['married_separate', 'review', "Deductions & credits copied — check them against this year's published figures."],
  ])('on a %s tab, a %s flag says so in one line', (status, flag, sentence) => {
    mount({ status, cloneFlag: flag })
    expect(screen.getByText(sentence)).toBeTruthy()
  })

  it('says nothing when the clone copied no figures', () => {
    mount({ cloneFlag: null })
    expect(screen.queryByText(/^Deductions & credits copied/)).toBeNull()
  })
})
