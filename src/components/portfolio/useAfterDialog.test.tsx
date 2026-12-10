import { render } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { describe, expect, it, vi } from 'vitest'

// The layer as the provider reports it: a live dialog (dialogOpen) and anything of it on screen, its exit copy
// included (dialogShown).
const layer = vi.hoisted(() => ({ value: { dialogOpen: false, dialogShown: false } }))
vi.mock('../details/DetailPanelProvider', () => ({ useDetailPanel: () => layer.value }))
import { useAfterDialogShown } from './useAfterDialog'

let show: (land: () => void) => void = () => {}
function Capture() {
  const value = useAfterDialogShown()
  useLayoutEffect(() => {
    show = value
  })
  return null
}

function at(rerender: (ui: React.ReactElement) => void, dialogOpen: boolean, dialogShown: boolean) {
  layer.value = { dialogOpen, dialogShown }
  rerender(<Capture />)
}

describe('useAfterDialogShown (2026-12-09 dialog polish spec §2.2)', () => {
  it('holds a show while the closed dialog’s copy is on screen, and plays it as the copy goes', () => {
    layer.value = { dialogOpen: false, dialogShown: true }
    const { rerender } = render(<Capture />)
    const reveal = vi.fn()
    show(reveal)
    expect(reveal).not.toHaveBeenCalled()
    at(rerender, false, false)
    expect(reveal).toHaveBeenCalledTimes(1)
  })

  it('drops a held show when a dialog opens over it — the reader pressed the row’s Edit during the beat', () => {
    layer.value = { dialogOpen: false, dialogShown: true }
    const { rerender } = render(<Capture />)
    const reveal = vi.fn()
    show(reveal)
    at(rerender, true, true)
    at(rerender, false, true)
    at(rerender, false, false)
    expect(reveal).not.toHaveBeenCalled()
  })

  it('plays at once with nothing of the layer on screen', () => {
    layer.value = { dialogOpen: false, dialogShown: false }
    render(<Capture />)
    const reveal = vi.fn()
    show(reveal)
    expect(reveal).toHaveBeenCalledTimes(1)
  })
})
