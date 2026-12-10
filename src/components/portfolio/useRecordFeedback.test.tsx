import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dialog from '../dialog/Dialog'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { installRealisticFocus } from '../../testing/realisticFocus'
import { armGrowIn } from '../feedback/rowMotion'
import { useRecordFeedback } from './useRecordFeedback'

// The real row motion, watched: jsdom has no element.animate, so it arms and moves nothing.
vi.mock('../feedback/rowMotion', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../feedback/rowMotion')>()
  return { ...actual, armGrowIn: vi.fn(actual.armGrowIn) }
})

// Browser focus rules (review decision I7): the page under a dialog is inert, and refuses the caret.
let restoreFocus: () => void = () => {}
beforeEach(() => {
  restoreFocus = installRealisticFocus()
  vi.mocked(armGrowIn).mockClear()
})
afterEach(() => {
  cleanup()
  restoreFocus()
  vi.restoreAllMocks()
})

type Feedback = ReturnType<typeof useRecordFeedback<{ amount: string }>>
let feedback: Feedback | null = null
const api = () => feedback as Feedback

/** A money-entry ledger in miniature: rows carrying `data-entry-id`, each with its Edit, and the entry
 *  form in a page-owned dialog whose caret goes back to "New entry" when it closes. */
function Ledger({ rows, onAmountBlur }: { rows: number[]; onAmountBlur?: () => void }) {
  const [open, setOpen] = useState(false)
  const newEntry = useRef<HTMLButtonElement>(null)
  // A page's list is state: one array per load, never one per render.
  const records = useMemo(() => rows.map((id) => ({ id })), [rows])
  // Taken apart first, as the pages do: the hooks lint reads every member of a ref-carrying object as a ref.
  const { formRef, ...own } = useRecordFeedback({ amount: '' }, records, 'data-entry-id')
  useLayoutEffect(() => {
    feedback = { formRef, ...own }
  })
  return (
    <>
      <ul>
        {rows.map((id) => (
          <li key={id} data-entry-id={id}>
            Entry {id}
            <button type="button" data-edit>
              Edit {id}
            </button>
          </li>
        ))}
      </ul>
      <button ref={newEntry} type="button" onClick={() => setOpen(true)}>
        New entry
      </button>
      <Dialog id="ledger:entry" open={open} title="New entry" keepMounted returnTo={newEntry} onClose={() => setOpen(false)}>
        <form ref={formRef} aria-label="Entry form">
          <input aria-label="Amount" onBlur={onAmountBlur} />
          <button type="submit">Add entry</button>
        </form>
      </Dialog>
    </>
  )
}

function renderLedger(rows: number[], onAmountBlur?: () => void) {
  const view = render(<DetailPanelProvider><Ledger rows={rows} onAmountBlur={onAmountBlur} /></DetailPanelProvider>)
  return (next: number[]) => view.rerender(<DetailPanelProvider><Ledger rows={next} onAmountBlur={onAmountBlur} /></DetailPanelProvider>)
}

const rowOf = (id: number) => document.querySelector<HTMLElement>(`[data-entry-id="${id}"]`)!
const editOf = (id: number) => screen.getByRole('button', { name: `Edit ${id}` })
const flashed = (id: number) => rowOf(id).hasAttribute('data-flash')
const openDialog = () => fireEvent.click(screen.getByRole('button', { name: 'New entry' }))
const closeDialog = () => fireEvent.click(within(screen.getByRole('dialog', { name: 'New entry' })).getByRole('button', { name: 'Close' }))

describe('useRecordFeedback — landings wait for the dialog (spec §10.1)', () => {
  it('without a dialog, lands on the saved row once the list reloads: revealed, flashed, its Edit focused', () => {
    const rerender = renderLedger([1, 2])
    act(() => api().saved({ amount: '' }, 3, true))
    rerender([1, 2, 3])
    expect(flashed(3)).toBe(true)
    expect(document.activeElement).toBe(editOf(3))
  })

  it('under a dialog, holds the landing while the dialog is open and lands it once the layer closes — the caret stays on the row', () => {
    const rerender = renderLedger([1, 2])
    openDialog()
    act(() => api().saved({ amount: '' }, 3, true))
    rerender([1, 2, 3])
    // Nothing moves behind the scrim.
    expect(flashed(3)).toBe(false)
    expect(screen.getByRole('dialog', { name: 'New entry' }).contains(document.activeElement)).toBe(true)
    closeDialog()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(flashed(3)).toBe(true)
    // Not handed back to "New entry" (the dialog's returnTo): the page's landing stands (I1).
    expect(document.activeElement).toBe(editOf(3))
  })

  it('lands a list that reloaded under the dialog however long the dialog then stays open', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1_000)
    const rerender = renderLedger([1])
    openDialog()
    act(() => api().saved({ amount: '' }, 2, false))
    now.mockReturnValue(2_000)
    rerender([1, 2])
    now.mockReturnValue(61_000)
    closeDialog()
    expect(flashed(2)).toBe(true)
  })

  it('still drops a reload that comes more than 10 s after the save', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1_000)
    const rerender = renderLedger([1])
    openDialog()
    act(() => api().saved({ amount: '' }, 2, false))
    now.mockReturnValue(12_000)
    rerender([1, 2])
    closeDialog()
    expect(flashed(2)).toBe(false)
  })

  it('a focusRow asked under a dialog blurs the form field now — its commit runs — and lands on the row once the layer closes', () => {
    const onAmountBlur = vi.fn()
    renderLedger([1, 2], onAmountBlur)
    openDialog()
    const amount = screen.getByRole('textbox', { name: 'Amount' })
    amount.focus()
    act(() => api().focusRow(2))
    expect(onAmountBlur).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('dialog', { name: 'New entry' })).toBeTruthy()
    closeDialog()
    expect(document.activeElement).toBe(editOf(2))
  })

  it('a focusRow with no dialog focuses the row at once, as before', () => {
    renderLedger([1, 2])
    act(() => api().focusRow(1))
    expect(document.activeElement).toBe(editOf(1))
  })
})

describe('useRecordFeedback — an add grows in (2026-12-09 dialog polish spec §9.1, D46)', () => {
  it('arms the grow for a saved row the list does not hold yet, before the reload renders it', () => {
    const rerender = renderLedger([1, 2])
    act(() => api().saved({ amount: '' }, 3, true))
    expect(vi.mocked(armGrowIn)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(armGrowIn)).toHaveBeenCalledWith('[data-entry-id="3"]')
    // The landing is the same as ever.
    rerender([1, 2, 3])
    expect(flashed(3)).toBe(true)
  })

  it('arms nothing for an edit (the row is already there) or a save that names no row', () => {
    renderLedger([1, 2])
    act(() => api().saved({ amount: '' }, 2, true))
    act(() => api().saved({ amount: '' }, null, false))
    expect(vi.mocked(armGrowIn)).not.toHaveBeenCalled()
  })
})

describe('useRecordFeedback — a refusal rings its field (2026-12-09 dialog polish spec §6.3)', () => {
  it('refuse brings the form and its field as reveal does, and rings the field; reveal, an opening, rings nothing', async () => {
    renderLedger([1, 2])
    openDialog()
    const amount = screen.getByRole('textbox', { name: 'Amount' })
    act(() => api().reveal('input'))
    await act(async () => { await Promise.resolve() })
    expect(document.activeElement).toBe(amount)
    expect(amount.hasAttribute('data-refused')).toBe(false)
    screen.getByRole('button', { name: 'Add entry' }).focus()
    act(() => api().refuse('input'))
    await act(async () => { await Promise.resolve() })
    expect(document.activeElement).toBe(amount)
    expect(amount.hasAttribute('data-refused')).toBe(true)
  })
})

// The caret and the eye wait for different things (2026-12-09 dialog polish spec §2.2, review C). The caret lands
// once, in the commit that closes the dialog layer — the provider's hand-back to "New entry" then finds it settled
// and leaves it there. The row's reveal and flash wait on while the closed dialog's exit copy is still on screen.
// jsdom has no Element.animate, and without it the dialog layer keeps no copy: stubbed here.
describe('useRecordFeedback — one caret move; the reveal and the flash wait for the exit copy', () => {
  const moves: Element[] = []
  const record = (event: FocusEvent) => { moves.push(event.target as Element) }
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'animate', { value: () => ({}), configurable: true, writable: true })
    moves.length = 0
  })
  afterEach(() => {
    document.removeEventListener('focusin', record)
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
    delete (Element.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView
  })
  const exitCopy = () => document.querySelector<HTMLElement>('.dialog-layer > .dialog')

  it('a row saved and reloaded under the dialog takes the caret as the dialog closes, straight to its Edit, and flashes once the copy has gone', () => {
    const rerender = renderLedger([1, 2])
    openDialog()
    act(() => api().saved({ amount: '' }, 3, true))
    rerender([1, 2, 3])
    document.addEventListener('focusin', record)
    closeDialog()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(moves).toEqual([editOf(3)])
    // The copy fades over the page: the row is not flashed under it.
    const copy = exitCopy() as HTMLElement
    expect(copy).not.toBeNull()
    expect(flashed(3)).toBe(false)
    fireEvent.animationEnd(copy)
    expect(exitCopy()).toBeNull()
    expect(flashed(3)).toBe(true)
    expect(moves).toEqual([editOf(3)])
  })

  it('a focusRow asked under the dialog: the caret on the row as the dialog closes, the row brought into view once the copy has gone', () => {
    const scrollIntoView = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', { value: scrollIntoView, configurable: true, writable: true })
    renderLedger([1, 2])
    openDialog()
    act(() => api().focusRow(2))
    document.addEventListener('focusin', record)
    closeDialog()
    expect(moves).toEqual([editOf(2)])
    const revealed = () => scrollIntoView.mock.contexts.includes(rowOf(2))
    expect(revealed()).toBe(false)
    fireEvent.animationEnd(exitCopy() as HTMLElement)
    expect(revealed()).toBe(true)
    // A focusRow is no save: nothing flashes.
    expect(flashed(2)).toBe(false)
    expect(moves).toEqual([editOf(2)])
  })
})
