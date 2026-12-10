import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import type { SecurityOut } from '../../types/api'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { installRealisticFocus } from '../../testing/realisticFocus'
import SecuritiesPanel from './SecuritiesPanel'

vi.mock('../../api/portfolio', () => ({
  createSecurity: vi.fn(),
  updateSecurity: vi.fn(),
  deleteSecurity: vi.fn(),
}))
vi.mock('../../api/prices', () => ({ putManualPrice: vi.fn() }))
vi.mock('../../api/lifecycle', () => ({ undoBatch: vi.fn() }))
import { putManualPrice } from '../../api/prices'

// The set-price dialog's "Unsaved changes" (2026-12-09 dialog polish spec §5, §4.2): SaveStatus's dirty line,
// shown while the typed price is not empty. An invented security only.

const CABIN: SecurityOut = {
  id: 9, ticker: 'CABIN', name: 'Lake cabin', industry: null, holding_type: 'private',
  is_manual_priced: true, is_active: true, annual_dividend: null, ex_div_date: null,
}

let restoreFocus: () => void = () => {}
beforeEach(() => { restoreFocus = installRealisticFocus() })
afterEach(() => {
  cleanup()
  restoreFocus()
  vi.resetAllMocks()
})

const renderPanel = () =>
  render(<DetailPanelProvider><SecuritiesPanel securities={[CABIN]} onChanged={vi.fn()} /></DetailPanelProvider>)
const openPrice = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Set price' }))
  return screen.getByRole('dialog', { name: 'Set price — CABIN' })
}
const dialog = () => screen.getByRole('dialog', { name: 'Set price — CABIN' })
const cue = () => within(dialog()).queryByText('Unsaved changes')
const priceBox = () => within(dialog()).getByLabelText('Price') as HTMLInputElement

describe('SecuritiesPanel — "Unsaved changes" in Set price', () => {
  it('appears after Cancel once a price is typed, in the dirty line’s markup, and goes when the box is empty', () => {
    renderPanel()
    const form = openPrice().querySelector('form')!
    expect(cue()).toBeNull()

    fireEvent.change(priceBox(), { target: { value: '412500' } })
    const line = cue()!
    expect(line.tagName).toBe('SPAN')
    expect(line.className).toBe('save-status save-status-dirty')
    expect(line.parentElement).toBe(form)
    expect(within(form).getByRole('button', { name: 'Cancel' }).nextElementSibling).toBe(line)

    // Spaces are no price: Save refuses them as empty, and nothing is lost.
    fireEvent.change(priceBox(), { target: { value: '   ' } })
    expect(cue()).toBeNull()
    fireEvent.change(priceBox(), { target: { value: '' } })
    expect(cue()).toBeNull()
  })

  it('steps aside while the price saves, and is back beside the refusal if it fails', async () => {
    let refuse!: (reason: unknown) => void
    vi.mocked(putManualPrice).mockReturnValue(new Promise((_, reject) => { refuse = reject }))
    renderPanel()
    openPrice()
    fireEvent.change(priceBox(), { target: { value: '412500' } })
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Save price' }))
    expect(cue()).toBeNull()

    await act(async () => refuse(new ApiError('price must be positive', 422)))
    expect(within(dialog()).getByRole('alert').textContent).toBe('price must be positive')
    expect(cue()).not.toBeNull()
  })

  it('starts clean on the next open: every open empties the box', () => {
    renderPanel()
    openPrice()
    fireEvent.change(priceBox(), { target: { value: '412500' } })
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    openPrice()
    expect(priceBox().value).toBe('')
    expect(cue()).toBeNull()
  })
})
