import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { ConfirmProvider } from '../feedback/confirm'
import { installRealisticFocus, pressDown, pressLikeABrowser, pressUp } from '../../testing/realisticFocus'
import { expectInDocumentOrder } from '../../testing/domOrder'
import TaxYearMenu from './TaxYearMenu'

// Browser focus rules (dialog surfaces, review decision I7): nothing in the inert page takes the
// caret while the dialog is open, so a landing on the trigger is real only after the dialog closed.
let restoreFocus: () => void = () => {}
beforeEach(() => {
  restoreFocus = installRealisticFocus()
})
afterEach(() => {
  cleanup()
  restoreFocus()
})

type MenuProps = Parameters<typeof TaxYearMenu>[0]

function props(): MenuProps {
  return {
    newYear: '2027', onNewYearChange: vi.fn(), onCreate: vi.fn().mockResolvedValue(true),
    creating: false, createError: null, yearMin: 1900, yearMax: 2100,
    createHint: 'Copies tables.', selectedYear: 2026, onDelete: vi.fn(),
  }
}

/** App.tsx's nesting: the confirm outside the dialog layer, so a question stands over a dialog. */
function mount(overrides: Partial<MenuProps> = {}) {
  let current = { ...props(), ...overrides }
  const tree = () => (
    <ConfirmProvider>
      <DetailPanelProvider>
        <TaxYearMenu {...current} />
      </DetailPanelProvider>
    </ConfirmProvider>
  )
  const view = render(tree())
  return {
    callbacks: current,
    update: (next: Partial<MenuProps>) => {
      current = { ...current, ...next }
      view.rerender(tree())
    },
  }
}

const trigger = () => screen.getByRole('button', { name: 'New tax year…' })
const dialog = () => screen.getByRole('dialog', { name: 'New tax year' })
const yearBox = () => document.getElementById('new-tax-year') as HTMLInputElement
const backdrop = () => document.querySelector('.dialog-layer > .dialog-backdrop') as HTMLElement

describe('New tax year… opens a dialog (2026-12-09 dialog surfaces spec §4 #16)', () => {
  it('opens a small dialog from the title row’s trigger, with the caret in the year box', () => {
    mount()
    expect(trigger().getAttribute('aria-haspopup')).toBe('dialog')
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('dialog')).toBeNull()
    // Mount on open: nothing of the form is in the document until asked.
    expect(yearBox()).toBeNull()

    fireEvent.click(trigger())
    expect(dialog().classList.contains('dialog-s')).toBe(true)
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    // The dialog is the surface now: no anchored popover inside it or beside the trigger.
    expect(document.querySelector('.popover-surface')).toBeNull()
    expect(yearBox().closest('.dialog-body')).not.toBeNull()
    expect(document.activeElement).toBe(yearBox())
  })

  it('keeps the box, its bounds, the copy hint and Create year, in that order', () => {
    mount()
    fireEvent.click(trigger())
    const box = within(dialog()).getByLabelText('New year') as HTMLInputElement
    expect(box).toBe(yearBox())
    expect(box.value).toBe('2027')
    expect(box.type).toBe('number')
    expect(box.getAttribute('min')).toBe('1900')
    expect(box.getAttribute('max')).toBe('2100')
    // The page words the bounds itself; the browser's own bubble never gets the chance.
    expect(box.closest('form')?.noValidate).toBe(true)
    expectInDocumentOrder(
      box,
      within(dialog()).getByRole('button', { name: 'Create year' }),
      within(dialog()).getByText('Copies tables.'),
      within(dialog()).getByRole('button', { name: 'Delete 2026…' }),
    )
  })

  // 2026-12-09 dialog polish D33, replacing D6: a click outside closes it as Escape does, asking nothing —
  // the page keeps the year typed (D34).
  it('closes on a click outside it, asking nothing, as Escape and × do, onto the trigger (D33)', () => {
    mount()
    fireEvent.click(trigger())
    fireEvent.change(yearBox(), { target: { value: '2031' } })
    fireEvent.pointerDown(backdrop())
    fireEvent.click(backdrop())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger())

    fireEvent.click(trigger())
    fireEvent.keyDown(yearBox(), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger())

    fireEvent.click(trigger())
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('hands Create to the page and, once the year exists, closes onto the trigger', async () => {
    const { callbacks } = mount()
    fireEvent.click(trigger())
    const create = within(dialog()).getByRole('button', { name: 'Create year' })
    fireEvent.click(create)
    expect(callbacks.onCreate).toHaveBeenCalledWith(create)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger())
  })

  it('stays open on a refused year, with the page’s sentence in its banner and the caret on Create', async () => {
    const { update } = mount({ onCreate: vi.fn().mockResolvedValue(false) })
    fireEvent.click(trigger())
    const create = within(dialog()).getByRole('button', { name: 'Create year' })
    // Where a pointer press leaves the caret in a browser (fireEvent.click alone moves nothing).
    act(() => create.focus())
    fireEvent.click(create)
    await act(async () => {})
    update({ createError: 'Enter a year between 1900 and 2100' })
    const banner = within(dialog()).getByRole('alert')
    expect(banner.textContent).toBe('Enter a year between 1900 and 2100')
    expect(banner.closest('.tax-year-dialog')).not.toBeNull()
    // The refusal moves nothing: the caret stays on the button that was pressed.
    expect(dialog()).toBeTruthy()
    expect(document.activeElement).toBe(create)
  })

  it('holds while the year is being created: × quiet, Escape claimed, Create busy and never disabled', () => {
    const { update } = mount()
    fireEvent.click(trigger())
    update({ creating: true })
    const close = within(dialog()).getByRole('button', { name: 'Close' })
    expect(close.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(close)
    expect(dialog()).toBeTruthy()
    // Claimed (defaultPrevented), and nothing closes.
    expect(fireEvent.keyDown(yearBox(), { key: 'Escape' })).toBe(false)
    expect(dialog()).toBeTruthy()
    const create = within(dialog()).getByRole('button', { name: 'Create year' })
    expect(create.getAttribute('aria-busy')).toBe('true')
    expect(create.hasAttribute('disabled')).toBe(false)
  })

  it('stands Delete {year}… in the dialog’s foot, quiet while no year is selected', () => {
    mount()
    fireEvent.click(trigger())
    const remove = within(dialog()).getByRole('button', { name: 'Delete 2026…' })
    const foot = remove.closest('.dialog-foot')
    expect(foot?.classList.contains('tax-year-delete')).toBe(true)
    expect(foot?.closest('.dialog-body')).not.toBeNull()
    expect(foot?.contains(yearBox())).toBe(false)
    cleanup()

    mount({ selectedYear: null })
    fireEvent.click(trigger())
    const shut = within(dialog()).getByRole('button', { name: 'Delete year…' })
    expect(shut.getAttribute('aria-disabled')).toBe('true')
    expect(shut.closest('.dialog-foot')).not.toBeNull()
  })
})

describe('Delete {year}… asks its anchored question over the dialog', () => {
  it('Cancel and one Escape put the question away and leave the dialog, the caret back on Delete', async () => {
    const { callbacks } = mount()
    fireEvent.click(trigger())
    const anchor = within(dialog()).getByRole('button', { name: 'Delete 2026…' })
    fireEvent.click(anchor)
    const question = await screen.findByRole('alertdialog')
    // The wording is unchanged.
    expect(question.textContent).toContain('Delete tax year 2026?')
    expect(question.textContent).toContain(
      'All of its inputs, brackets and deductions & credits will be deleted. This cannot be undone.',
    )
    expect(document.activeElement).toBe(within(question).getByRole('button', { name: 'Cancel' }))
    fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(document.activeElement).toBe(anchor)
    expect(dialog()).toBeTruthy()

    fireEvent.click(anchor)
    await screen.findByRole('alertdialog')
    // One Escape where the caret is (the question's Cancel): the question claims it first.
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(dialog()).toBeTruthy()
    expect(document.activeElement).toBe(anchor)
    // The next Escape is the dialog's.
    fireEvent.keyDown(anchor, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger())
    expect(callbacks.onDelete).not.toHaveBeenCalled()
  })

  // A press outside the bubble answers it (Cancel), and that is all it does: the dialog under it is no
  // more pressed on than the page is (2026-12-09 dialog polish, lane review). Before the dim closed this
  // dialog (D33) it never could; now the layer reads whether any question is open as the press begins.
  it('a press on the dim while it asks answers Cancel and leaves the dialog open', async () => {
    const { callbacks } = mount()
    fireEvent.click(trigger())
    const anchor = within(dialog()).getByRole('button', { name: 'Delete 2026…' })
    fireEvent.click(anchor)
    await screen.findByRole('alertdialog')
    // The press's two halves as a browser runs them, the answer landing between them.
    pressDown(backdrop())
    await act(async () => {})
    pressUp(backdrop())
    await act(async () => {})
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(dialog()).toBeTruthy()
    expect(document.activeElement).toBe(anchor)
    expect(callbacks.onDelete).not.toHaveBeenCalled()
    // The next press on the dim is the reader's again: the dialog closes, onto the trigger.
    pressLikeABrowser(backdrop())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('a press on the dialog’s × while it asks answers Cancel too, and closes nothing more', async () => {
    const { callbacks } = mount()
    fireEvent.click(trigger())
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete 2026…' }))
    await screen.findByRole('alertdialog')
    const close = within(dialog()).getByRole('button', { name: 'Close' })
    pressDown(close)
    await act(async () => {})
    pressUp(close)
    await act(async () => {})
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(dialog()).toBeTruthy()
    expect(callbacks.onDelete).not.toHaveBeenCalled()
    // The next press on the × is the reader's word: the dialog closes, onto the trigger.
    pressLikeABrowser(close)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('deletes only after acceptance, then closes onto the trigger', async () => {
    const { callbacks } = mount()
    fireEvent.click(trigger())
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete 2026…' }))
    const question = await screen.findByRole('alertdialog')
    expect(callbacks.onDelete).not.toHaveBeenCalled()
    fireEvent.click(within(question).getByRole('button', { name: 'Delete 2026' }))
    await waitFor(() => expect(callbacks.onDelete).toHaveBeenCalledOnce())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('a selection change while the question is open cannot delete either year', async () => {
    const { callbacks, update } = mount()
    fireEvent.click(trigger())
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete 2026…' }))
    const question = await screen.findByRole('alertdialog')
    update({ selectedYear: 2025 })
    fireEvent.click(within(question).getByRole('button', { name: 'Delete 2026' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(callbacks.onDelete).not.toHaveBeenCalled()
  })
})
