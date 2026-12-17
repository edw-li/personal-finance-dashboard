import { useState } from 'react'
import type { ReactElement } from 'react'
import ToastProvider from '../ToastProvider'
import { undoBatch } from '../../api/lifecycle'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SecurityOut } from '../../types/api'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { ConfirmProvider } from '../feedback/confirm'
import { installRealisticFocus } from '../../testing/realisticFocus'
import SecuritiesPanel from './SecuritiesPanel'

vi.mock('../../api/portfolio', () => ({
  createSecurity: vi.fn().mockResolvedValue({}),
  updateSecurity: vi.fn().mockResolvedValue({}),
  deleteSecurity: vi.fn().mockResolvedValue({ batchId: 'security-batch' }),
}))
vi.mock('../../api/prices', () => ({
  putManualPrice: vi.fn().mockResolvedValue({}),
}))
import { createSecurity, deleteSecurity, updateSecurity } from '../../api/portfolio'
import { putManualPrice } from '../../api/prices'

vi.mock('../../api/lifecycle', () => ({ undoBatch: vi.fn().mockResolvedValue({}) }))

// Browser focus rules (dialog surfaces spec §10.1, I7): the page under a dialog is inert and refuses the
// caret, so every focus assertion below is one a browser would make too.
let restoreFocus: () => void = () => {}
afterEach(() => {
  cleanup()
  restoreFocus()
})
// Call counts are per-test; clearAllMocks keeps the factory's mockResolvedValue.
beforeEach(() => {
  vi.clearAllMocks()
  restoreFocus = installRealisticFocus()
})

/** The panel as the app renders it: inside the detail panel provider, whose dialog layer holds the
 *  manual-price form (2026-12-09 dialog surfaces spec #15). */
// With the confirm provider App.tsx has above the dialog layer: it asks before a typed price is thrown away
// (2026-12-09 dialog polish D35).
const renderWithDialogs = (ui: ReactElement) =>
  render(<ConfirmProvider><DetailPanelProvider>{ui}</DetailPanelProvider></ConfirmProvider>)

it('focuses the newly created security after its list reloads', async () => {
  vi.mocked(createSecurity).mockResolvedValueOnce(manualPriced)
  function Host() {
    const [rows, setRows] = useState<SecurityOut[]>([])
    return <SecuritiesPanel securities={rows} onChanged={() => Promise.resolve().then(() => setRows([manualPriced]))} />
  }
  renderWithDialogs(<Host />)
  fireEvent.click(screen.getByRole('button', { name: '+ Add security' }))
  fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'HOUSE' } })
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Primary home' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add security' }))
  const edit = await screen.findByRole('button', { name: 'Edit' })
  await waitFor(() => expect(document.activeElement).toBe(edit))
  expect(edit.closest('tr')?.hasAttribute('data-flash')).toBe(true)
})

it('focuses the missing security field and the missing manual price', async () => {
  renderWithDialogs(<SecuritiesPanel securities={[manualPriced]} onChanged={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '+ Add security' }))
  fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'NEW' } })
  const add = screen.getByRole('button', { name: 'Add security' })
  add.focus()
  fireEvent.click(add)
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Name')))
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'New' } })
  expect(screen.queryByText('Ticker and name are required')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Close the new security form' }))
  fireEvent.click(screen.getByRole('button', { name: 'Set price' }))
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Price')))
  const savePrice = screen.getByRole('button', { name: 'Save price' })
  savePrice.focus()
  fireEvent.click(savePrice)
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Price')))
  expect(screen.getByText('Price is required')).toBeTruthy()
})

it('focuses the manual price when its editor opens', async () => {
  renderWithDialogs(<SecuritiesPanel securities={[manualPriced]} onChanged={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Set price' }))
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Price')))
})

// Auto-priced: refresh owns annual_dividend/ex_div_date, so the panel hides the field.
const autoPriced: SecurityOut = {
  id: 1, ticker: 'NVDA', name: 'NVIDIA', industry: 'Semis', holding_type: 'stock',
  is_manual_priced: false, is_active: true, annual_dividend: '0.0400', ex_div_date: '2026-06-10',
}

// Manual-priced: refresh never touches it, so the dividend IS editable here.
const manualPriced: SecurityOut = {
  id: 2, ticker: 'HOUSE', name: 'Primary home', industry: null, holding_type: 'private',
  is_manual_priced: true, is_active: true, annual_dividend: null, ex_div_date: null,
}

// The same row carrying a stored 4dp dividend — the precision the display must not round off.
const manualWithDividend: SecurityOut = { ...manualPriced, annual_dividend: '1.2345' }

describe('SecuritiesPanel', () => {
  it('keeps a dismissed add draft separate from edits and restores focus to the list', async () => {
    renderWithDialogs(<SecuritiesPanel securities={[manualPriced]} onChanged={vi.fn()} />)
    const add = screen.getByRole('button', { name: '+ Add security' })
    const edit = screen.getByRole('button', { name: 'Edit' })
    expect(add.getAttribute('aria-haspopup')).toBe('dialog')
    expect(edit.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(add)
    const dialog = screen.getByRole('dialog', { name: 'Add security' })
    const ticker = within(dialog).getByLabelText('Ticker')
    await waitFor(() => expect(document.activeElement).toBe(ticker))
    fireEvent.change(ticker, { target: { value: 'NEW' } })
    fireEvent.keyDown(ticker, { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(add))
    expect(add.textContent).toContain('draft kept')
    fireEvent.click(edit)
    const editing = screen.getByRole('dialog', { name: 'Edit security' })
    expect((within(editing).getByLabelText('Ticker') as HTMLInputElement).disabled).toBe(true)
    await waitFor(() => expect(document.activeElement).toBe(within(editing).getByLabelText('Name')))
    fireEvent.click(within(editing).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(document.activeElement).toBe(edit))
    fireEvent.click(add)
    expect((screen.getByLabelText('Ticker') as HTMLInputElement).value).toBe('NEW')
    fireEvent.click(screen.getByRole('button', { name: 'Discard draft — new security' }))
    expect((screen.getByLabelText('Ticker') as HTMLInputElement).value).toBe('')
    expect(createSecurity).not.toHaveBeenCalled()
  })

  it('round-trips the hidden annual dividend when editing an auto-priced security', async () => {
    const onChanged = vi.fn()
    render(<SecuritiesPanel securities={[autoPriced, manualPriced]} onChanged={onChanged} />)
    const editButtons = screen.getAllByRole('button', { name: 'Edit' })
    // Offered on manual-priced rows, where the edit survives the next refresh…
    fireEvent.click(editButtons[1])
    expect(screen.getByLabelText(/annual dividend/i)).toBeTruthy()
    // …and hidden on auto-priced ones (Task 14 review I2): refresh would overwrite it.
    fireEvent.click(editButtons[0])
    expect(screen.queryByLabelText(/annual dividend/i)).toBeNull()
    // Exercise the serializer directly; the unchanged form's Save is correctly quiet.
    fireEvent.submit(screen.getByRole('button', { name: /save changes/i }).closest('form')!)
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    // Hidden must not mean blanked: the PATCH carries the stored value back unchanged,
    // otherwise saving any other field silently nulls the dividend. Exact shape — an
    // extra or missing key here is a wire-contract change.
    expect(vi.mocked(updateSecurity)).toHaveBeenCalledWith(1, {
      name: 'NVIDIA',
      industry: 'Semis',
      holding_type: 'stock',
      annual_dividend: '0.0400',
      is_manual_priced: false,
      is_active: true,
    })
  })

  it('canonicalizes a manual price at the wire boundary with no blur', async () => {
    const onChanged = vi.fn()
    renderWithDialogs(<SecuritiesPanel securities={[manualPriced]} onChanged={onChanged} />)
    fireEvent.click(screen.getByRole('button', { name: 'Set price' }))
    // Exact 'Price': the entry form's checkbox label reads "Manual price", which a loose
    // /price/i would match too.
    const input = screen.getByLabelText('Price') as HTMLInputElement
    // The one AmountInput that is NOT inside a column-flex label: .field-input's width:100%
    // would stretch it across its line, so `.price-form .price-mini` bounds it (it did the same
    // in the old nowrap actions cell). Asserted because jsdom cannot see the layout the class
    // exists to fix — if the hook ever detaches, only this catches it.
    expect(input.className).toContain('price-mini')
    expect(input.closest('form')?.className).toBe('price-form')
    fireEvent.change(input, { target: { value: '$123.4567' } })
    // kind="plain" still runs the tolerant parse — parseAmount is kind-independent, so "$"
    // and grouping commas are stripped for the display exactly as for money. Only the
    // "=" evaluator and the ECHO differ: money would render "$123.46" here and hide the
    // last two digits of a 4dp column, so the display stays verbatim-canonical instead.
    expect(input.value).toBe('123.4567')
    // Typed and clicked, never blurred — the belt is what canonicalizes.
    fireEvent.click(screen.getByRole('button', { name: 'Save price' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(vi.mocked(putManualPrice)).toHaveBeenCalledWith('HOUSE', { price: '123.4567' })
  })

  it('never evaluates an =-expression in the manual price — cell AND belt refuse', async () => {
    const onChanged = vi.fn()
    renderWithDialogs(<SecuritiesPanel securities={[manualPriced]} onChanged={onChanged} />)
    fireEvent.click(screen.getByRole('button', { name: 'Set price' }))
    const input = screen.getByLabelText('Price') as HTMLInputElement
    // A REAL focus/blur cycle, which is the half a payload-only pin cannot reach: with a
    // money kind the cell itself would commit the evaluator's 2dp '33.33' into state on
    // blur, and the belt would then ship that verbatim — evaluation happening anyway
    // through the input side. kind="plain" is what closes it, so both halves are asserted.
    act(() => input.focus())
    fireEvent.change(input, { target: { value: '=100/3' } })
    act(() => input.blur())
    expect(input.value).toBe('=100/3') // the cell did not evaluate
    fireEvent.click(screen.getByRole('button', { name: 'Save price' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    // …and neither did the belt. price is a 4dp column: '=100/3' is 33.3333, which the 2dp
    // evaluator would coarsen to 33.33. The text travels verbatim and the server's 422 is
    // the backstop, exactly as for any other garbage typed here.
    expect(vi.mocked(putManualPrice)).toHaveBeenCalledWith('HOUSE', { price: '=100/3' })
  })

  it('shows a stored 4dp annual dividend verbatim — no lossy 2dp $ echo', () => {
    render(<SecuritiesPanel securities={[manualWithDividend]} onChanged={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    // annual_dividend is a 4dp column too: a money echo would render "$1.23" and hide two
    // stored digits, so this field is plain-kind as well.
    expect((screen.getByLabelText(/annual dividend/i) as HTMLInputElement).value).toBe('1.2345')
  })

  it('instant-deleting the row being edited resets the form to create mode', async () => {
    const onChanged = vi.fn()
    render(<SecuritiesPanel securities={[autoPriced]} onChanged={onChanged} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByRole('button', { name: /save changes/i })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    // Back to create mode: a stale editingId would PATCH the deleted id on the next save.
    expect(await screen.findByRole('button', { name: /add security/i })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /save changes/i })).toBeNull()
  })

  it('keeps the ledger in a .holdings-scroll scroller so the sticky row actions can pin (2026-09-13 polish §7)', () => {
    const { container } = render(<SecuritiesPanel securities={[autoPriced, manualPriced]} onChanged={vi.fn()} />)
    const scroller = container.querySelector('.holdings-scroll') as HTMLElement
    expect(scroller).not.toBeNull()
    expect(scroller.querySelector('table.port-table')).not.toBeNull()
    expect(scroller.querySelector('td.row-actions')).not.toBeNull()
    // …and that scroller is the capped table box (2026-09-24 table-scroll spec §3.3).
    expect(scroller.classList.contains('table-scroll')).toBe(true)
    expect(screen.getByRole('region', { name: 'Securities table' })).toBe(scroller)
  })
})


it('restores the original security and focuses it after the list reload', async () => {
  let restored = false
  vi.mocked(undoBatch).mockImplementationOnce(async () => { restored = true; return {} as Awaited<ReturnType<typeof undoBatch>> })
  function Host() {
    const [rows, setRows] = useState([manualPriced])
    return <ToastProvider><SecuritiesPanel securities={rows}
      onChanged={async () => { await Promise.resolve(); setRows(restored ? [manualPriced] : []) }} /></ToastProvider>
  }
  render(<Host />)
  const remove = screen.getByRole('button', { name: 'Delete' })
  remove.focus()
  fireEvent.click(remove)
  await screen.findByText('Deleted security HOUSE')
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
  expect(document.activeElement).not.toBe(document.body)
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  await screen.findByText('Restored security HOUSE')
  const row = screen.getByRole('button', { name: 'Edit' }).closest('tr')!
  expect(row.getAttribute('data-security-id')).toBe('2')
  // The restored row's kebab: Delete sat in its menu (2026-12-16 secondary tabs UX spec §3.2).
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions for HOUSE' }))
  expect(row.hasAttribute('data-flash')).toBe(true)
  expect(undoBatch).toHaveBeenCalledWith('security-batch')
  expect(createSecurity).not.toHaveBeenCalled()
})

// --- Quiet rows (2026-12-16 secondary tabs UX spec §3) ------------------------------------------------

describe('Securities rows: Edit on hover, the rest in the row’s menu (spec §3.4)', () => {
  const menuOf = (ticker: string) => screen.getByRole('group', { name: `More actions for ${ticker}` })
  const items = (ticker: string) => [...menuOf(ticker).querySelectorAll('button')].map((button) => button.textContent)

  it('puts Edit first, then Set price (manual-priced rows only) and Delete, last, in the menu', () => {
    render(<SecuritiesPanel securities={[autoPriced, manualPriced]} onChanged={vi.fn()} />)
    for (const ticker of ['NVDA', 'HOUSE']) {
      const cell = menuOf(ticker).closest('td.row-actions') as HTMLElement
      const edit = within(cell).getByRole('button', { name: 'Edit' })
      const more = within(cell).getByRole('button', { name: `More actions for ${ticker}` })
      expect(edit.classList.contains('row-action-primary')).toBe(true)
      expect(edit.nextElementSibling).toBe(more)
      expect(more.getAttribute('popovertarget')).toBe(menuOf(ticker).id)
    }
    expect(items('NVDA')).toEqual(['Delete'])
    expect(items('HOUSE')).toEqual(['Set price', 'Delete'])
    expect(within(menuOf('HOUSE')).getByRole('button', { name: 'Delete' }).classList.contains('row-action-danger')).toBe(true)
  })

  it('shuts the kebabs while a delete is in flight: the menu cannot open', async () => {
    let finish!: (value: { batchId: string | null }) => void
    vi.mocked(deleteSecurity).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    render(<ToastProvider><SecuritiesPanel securities={[autoPriced, manualPriced]} onChanged={vi.fn()} /></ToastProvider>)
    const more = screen.getByRole('button', { name: 'More actions for HOUSE' })
    expect(more.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(within(menuOf('NVDA')).getByRole('button', { name: 'Delete' }))
    expect(more.getAttribute('aria-disabled')).toBe('true')
    const press = new MouseEvent('click', { bubbles: true, cancelable: true })
    more.dispatchEvent(press)
    expect(press.defaultPrevented).toBe(true)
    await act(async () => finish({ batchId: null }))
    await waitFor(() => expect(more.getAttribute('aria-disabled')).toBeNull())
  })

  it('lands a delete’s caret on the neighbour’s kebab, and an Undo’s on the restored row’s', async () => {
    let restored = false
    vi.mocked(undoBatch).mockImplementationOnce(async () => { restored = true; return {} as Awaited<ReturnType<typeof undoBatch>> })
    function Host() {
      const [rows, setRows] = useState([autoPriced, manualPriced])
      return <ToastProvider><SecuritiesPanel securities={rows}
        onChanged={async () => { await Promise.resolve(); setRows(restored ? [autoPriced, manualPriced] : [manualPriced]) }} /></ToastProvider>
    }
    render(<Host />)
    fireEvent.click(within(menuOf('NVDA')).getByRole('button', { name: 'Delete' }))
    await screen.findByText('Deleted security NVDA')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions for HOUSE' }))
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await screen.findByText('Restored security NVDA')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions for NVDA' }))
  })
})

// --- Set price in its dialog (2026-12-09 dialog surfaces spec #15) ------------------------------------

describe('Set price in its dialog (dialog surfaces spec #15)', () => {
  const dialogOf = (name: string) => screen.getByRole('dialog', { name })
  const noDialog = () => expect(screen.queryByRole('dialog')).toBeNull()
  const setPrice = () => screen.getByRole('button', { name: 'Set price' })
  // Set price sits in the row's menu, which a browser cannot focus while it is closed: the caret comes back
  // to the row's kebab (2026-12-16 secondary tabs UX spec §3.2).
  const more = () => screen.getByRole('button', { name: 'More actions for HOUSE' })

  it('opens a small dialog named for its ticker, the Price box on the caret', async () => {
    renderWithDialogs(<SecuritiesPanel securities={[autoPriced, manualPriced]} onChanged={vi.fn()} />)
    // Manual-priced rows only; it says it opens a dialog.
    expect(screen.getAllByRole('button', { name: 'Set price' })).toHaveLength(1)
    expect(setPrice().getAttribute('aria-haspopup')).toBe('dialog')
    noDialog()
    fireEvent.click(setPrice())
    const dialog = dialogOf('Set price — HOUSE')
    expect(dialog.classList.contains('dialog-s')).toBe(true)
    const box = within(dialog).getByLabelText('Price')
    expect(box.closest('form')?.className).toBe('price-form')
    await waitFor(() => expect(document.activeElement).toBe(box))
    // The row's actions cell keeps its buttons only: the form is the dialog's.
    expect(setPrice().closest('td')?.querySelector('form')).toBeNull()
  })

  it('closes on Escape, × and Cancel, the caret back on the row’s kebab', async () => {
    renderWithDialogs(<SecuritiesPanel securities={[manualPriced]} onChanged={vi.fn()} />)
    const ways: Array<[string, (dialog: HTMLElement) => void]> = [
      ['Escape', (dialog) => fireEvent.keyDown(within(dialog).getByLabelText('Price'), { key: 'Escape' })],
      ['×', (dialog) => fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))],
      ['Cancel', (dialog) => fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))],
    ]
    for (const [way, close] of ways) {
      fireEvent.click(setPrice())
      const dialog = dialogOf('Set price — HOUSE')
      await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByLabelText('Price')))
      close(dialog)
      noDialog()
      expect(document.activeElement, way).toBe(more())
    }
    expect(putManualPrice).not.toHaveBeenCalled()
  })

  // A browser without the Popover API draws the menu's items in the row, and the kebab may not take the
  // caret there: closing then lands it on the row's own Set price, never on <body>.
  it('falls back to the row’s Set price when the kebab does not take the caret', async () => {
    renderWithDialogs(<SecuritiesPanel securities={[manualPriced]} onChanged={vi.fn()} />)
    const refuse = vi.spyOn(more(), 'focus').mockImplementation(() => {})
    try {
      fireEvent.click(setPrice())
      const dialog = dialogOf('Set price — HOUSE')
      await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByLabelText('Price')))
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
      noDialog()
      expect(refuse).toHaveBeenCalled()
      expect(document.activeElement).toBe(setPrice())
    } finally {
      refuse.mockRestore()
    }
  })

  // 2026-12-09 dialog polish D33, replacing D6: a click on the backdrop closes it as Escape does — at once
  // with the box empty, after the question with a price typed (D34, D35).
  it('closes on a click on the backdrop, asking first when a typed price would be lost (D33, D35)', async () => {
    renderWithDialogs(<SecuritiesPanel securities={[manualPriced]} onChanged={vi.fn()} />)
    const question = () => screen.queryByRole('alertdialog', { name: 'Discard your changes?' })
    const clickOutside = () => {
      const backdrop = document.querySelector('.dialog-backdrop') as HTMLElement
      fireEvent.pointerDown(backdrop)
      fireEvent.click(backdrop)
    }
    const openOnTheBox = async () => {
      fireEvent.click(setPrice())
      const dialog = dialogOf('Set price — HOUSE')
      await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByLabelText('Price')))
      return dialog
    }
    await openOnTheBox()
    clickOutside()
    expect(question()).toBeNull()
    noDialog()
    expect(document.activeElement).toBe(more())

    const dialog = await openOnTheBox()
    fireEvent.change(within(dialog).getByLabelText('Price'), { target: { value: '98.25' } })
    clickOutside()
    expect(question()).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    await act(async () => {})
    expect(dialogOf('Set price — HOUSE')).toBe(dialog)
    expect(document.activeElement).toBe(within(dialog).getByLabelText('Price'))
    clickOutside()
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await act(async () => {})
    noDialog()
    expect(document.activeElement).toBe(more())
    expect(putManualPrice).not.toHaveBeenCalled()
  })

  it('says "Price is required" inside the still-open dialog and puts the caret back in the box', async () => {
    renderWithDialogs(<SecuritiesPanel securities={[manualPriced]} onChanged={vi.fn()} />)
    fireEvent.click(setPrice())
    const dialog = dialogOf('Set price — HOUSE')
    const save = within(dialog).getByRole('button', { name: 'Save price' })
    save.focus()
    fireEvent.click(save)
    expect(within(dialog).getByText('Price is required')).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByLabelText('Price')))
    expect(dialogOf('Set price — HOUSE')).toBe(dialog)
    expect(putManualPrice).not.toHaveBeenCalled()
  })

  it('closes after a save, flashes the row and hands the caret back to its kebab', async () => {
    const onChanged = vi.fn()
    renderWithDialogs(<SecuritiesPanel securities={[manualPriced]} onChanged={onChanged} />)
    fireEvent.click(setPrice())
    const dialog = dialogOf('Set price — HOUSE')
    fireEvent.change(within(dialog).getByLabelText('Price'), { target: { value: '123.4567' } })
    const save = within(dialog).getByRole('button', { name: 'Save price' })
    save.focus()
    fireEvent.click(save)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(putManualPrice).toHaveBeenCalledWith('HOUSE', { price: '123.4567' })
    expect(onChanged).toHaveBeenCalled()
    expect(setPrice().closest('tr')?.hasAttribute('data-flash')).toBe(true)
    expect(document.activeElement).toBe(more())
  })

  // The row's flash is for the reader to see (2026-12-09 dialog polish spec §2.2): it waits for the closed dialog's
  // exit copy — its "Saved" beat, then its fade — to go. The caret does not wait: it is back on the row's kebab
  // as the dialog closes. jsdom has no Element.animate, and without it the dialog layer keeps no copy: stubbed here.
  it('flashes the row only once the closed dialog’s exit copy has gone; the caret is back on the kebab at once', async () => {
    Object.defineProperty(HTMLElement.prototype, 'animate', { value: () => ({}), configurable: true, writable: true })
    try {
      renderWithDialogs(<SecuritiesPanel securities={[manualPriced]} onChanged={vi.fn()} />)
      fireEvent.click(setPrice())
      const dialog = dialogOf('Set price — HOUSE')
      fireEvent.change(within(dialog).getByLabelText('Price'), { target: { value: '123.4567' } })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Save price' }))
      await waitFor(noDialog)
      expect(document.activeElement).toBe(more())
      const flashed = () => setPrice().closest('tr')?.hasAttribute('data-flash')
      const copy = document.querySelector<HTMLElement>('.dialog-layer > .dialog') as HTMLElement
      expect(copy).not.toBeNull()
      const layer = copy.parentElement as HTMLElement
      expect(layer.classList.contains('is-beating')).toBe(true)
      expect(flashed()).toBe(false)
      fireEvent.pointerDown(layer)
      expect(layer.classList.contains('is-leaving')).toBe(true)
      expect(flashed()).toBe(false)
      fireEvent.animationEnd(copy)
      expect(document.querySelector('.dialog-layer')).toBeNull()
      expect(flashed()).toBe(true)
      expect(document.activeElement).toBe(more())
    } finally {
      delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
    }
  })

  it('holds ×, Escape and Cancel while the price is on the wire', async () => {
    let finish!: () => void
    vi.mocked(putManualPrice).mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve({} as never) }))
    renderWithDialogs(<SecuritiesPanel securities={[manualPriced]} onChanged={vi.fn()} />)
    fireEvent.click(setPrice())
    const dialog = dialogOf('Set price — HOUSE')
    fireEvent.change(within(dialog).getByLabelText('Price'), { target: { value: '123.4567' } })
    const save = within(dialog).getByRole('button', { name: 'Save price' })
    fireEvent.click(save)
    const x = within(dialog).getByRole('button', { name: 'Close' })
    await waitFor(() => expect(x.getAttribute('aria-disabled')).toBe('true'))
    expect(save.getAttribute('aria-busy')).toBe('true')
    fireEvent.click(x)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    fireEvent.keyDown(save, { key: 'Escape' })
    expect(dialogOf('Set price — HOUSE')).toBe(dialog)
    await act(async () => {
      finish()
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
