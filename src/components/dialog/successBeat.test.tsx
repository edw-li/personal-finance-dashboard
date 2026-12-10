import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useLayoutEffect, useRef, useState } from 'react'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dialog from './Dialog'
import { snapshotDialog } from './snapshot'
import { findBeatButton, placeLike, showGhostPhase, stageSuccess } from './successBeat'
import DetailPanelProvider, { useDetailPanel } from '../details/DetailPanelProvider'
import BusyButton from '../feedback/BusyButton'
import { FormAddSlot } from '../feedback/FormAddSlot'
import { SUCCESS_LABEL } from '../feedback/successMark'
import { useFormDialog } from '../feedback/useFormDialog'
import type { SaveStatusKind } from '../feedback/useSaveState'
import { MOTION_MS } from '../../theme/motion'

// The success beat (2026-12-09 dialog polish spec §6.1): a page that closes its dialog as its save resolves
// gets a still copy whose Save says it saved, held for the beat, then the exit's fade. jsdom has no Web
// Animations, so every test that wants a copy stubs `animate`, as the exit's own tests do.

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** A dialog as the provider draws one, its foot's Save busy — what a copy taken mid-save holds. */
function busyDialog(label = 'Add exception', successLabel?: string): HTMLElement {
  const { container } = render(
    <section className="dialog" role="dialog">
      <header className="dialog-header"><BusyButton className="dialog-icon-button" busy>×</BusyButton></header>
      <div className="dialog-body">
        <form>
          <input aria-label="Shares" defaultValue="12" />
          <div className="form-inset-foot">
            <BusyButton type="submit" className="button button-primary" busy successLabel={successLabel}>{label}</BusyButton>
            <BusyButton type="button" className="button" busy>Close</BusyButton>
          </div>
        </form>
      </div>
    </section>,
  )
  return container.firstElementChild as HTMLElement
}

describe('successBeat — staging the copy', () => {
  it("finds the busy Save in the copy's body: the first, never the header's", () => {
    const copy = snapshotDialog(busyDialog()).node
    expect(findBeatButton(copy)?.textContent).toBe('Add exception')
  })

  it('keeps the button\'s success word in the copy (snapshot.ts lets data-success-label paint)', () => {
    const copy = snapshotDialog(busyDialog('Create year', 'Created')).node
    expect(findBeatButton(copy)?.getAttribute('data-success-label')).toBe('Created')
  })

  it("dresses it in BusyButton's own success look: the mark where the spinner was, its word, no longer busy", () => {
    const copy = snapshotDialog(busyDialog('Create year', 'Created')).node
    const button = stageSuccess(copy) as HTMLElement
    expect(button).not.toBeNull()
    expect(button.classList.contains('is-success')).toBe(true)
    // Crossfades from the busy face the copy had (feedback.css's busy-fill-in).
    expect(button.classList.contains('is-morphing')).toBe(true)
    expect(button.hasAttribute('aria-busy')).toBe(false)
    // Still quiet, as a saved Save is — and the rules that lift the success look over the quiet ones need it.
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(Array.from(button.children).map((child) => child.className)).toEqual(['busy-mark', 'busy-button-label'])
    expect(button.querySelector('.busy-button-label')?.textContent).toBe('Created')
    // The very mark the live button draws.
    const { container } = render(<BusyButton success>Save</BusyButton>)
    expect(button.querySelector('.busy-mark')?.outerHTML).toBe(container.querySelector('.busy-mark')?.outerHTML)
  })

  it('says "Saved" for a button that names no word of its own', () => {
    const copy = snapshotDialog(busyDialog()).node
    copy.querySelector('[data-success-label]')?.removeAttribute('data-success-label')
    expect(stageSuccess(copy)?.querySelector('.busy-button-label')?.textContent).toBe(SUCCESS_LABEL)
  })

  it('stages nothing in a copy with no busy BusyButton in its body', () => {
    const copy = snapshotDialog(busyDialog()).node
    copy.querySelectorAll('.dialog-body [aria-busy]').forEach((button) => button.removeAttribute('aria-busy'))
    expect(stageSuccess(copy)).toBeNull()
    expect(copy.querySelector('.is-success')).toBeNull()
  })

  it("stands a copy taken earlier where the live dialog stands now (its --dialog-top), or drops a place it no longer has", () => {
    const live = document.createElement('section')
    const earlier = document.createElement('section')
    earlier.style.setProperty('--dialog-top', '96px')
    live.style.setProperty('--dialog-top', '140px')
    placeLike(earlier, live)
    expect(earlier.style.getPropertyValue('--dialog-top')).toBe('140px')
    live.style.removeProperty('--dialog-top')
    placeLike(earlier, live)
    expect(earlier.style.getPropertyValue('--dialog-top')).toBe('')
  })

  it('shows the copy still for the beat, then fading — inert either way', () => {
    const copy = snapshotDialog(busyDialog()).node
    showGhostPhase(copy, 'beat')
    expect(copy.classList.contains('is-beat')).toBe(true)
    expect(copy.classList.contains('is-leaving')).toBe(false)
    expect(copy.hasAttribute('inert')).toBe(true)
    showGhostPhase(copy, 'fade')
    expect(copy.classList.contains('is-beat')).toBe(false)
    expect(copy.classList.contains('is-leaving')).toBe(true)
  })
})

/** A page's form dialog: Save runs, and the page closes the dialog as the save resolves. */
let land: () => void = () => {}
let stopSaving: () => void = () => {}
let closeLater: () => void = () => {}
function NewException({ beat, plainSave = false, shown = true, savingFromOpen = false }: {
  beat?: boolean
  plainSave?: boolean
  shown?: boolean
  /** Busy from the start, as a form held for a whole edit is: no save is seen to begin. */
  savingFromOpen?: boolean
}) {
  const [open, setOpen] = useState(true)
  const [saving, setSaving] = useState(savingFromOpen)
  useLayoutEffect(() => {
    // The save resolves and the page lets the dialog go in one continuation (useFormDialog's close).
    land = () => {
      setSaving(false)
      setOpen(false)
    }
    stopSaving = () => setSaving(false)
    closeLater = () => setOpen(false)
  })
  if (!shown) return null
  return (
    <Dialog id="comp:exception" open={open} title="New exception" busy={saving} beat={beat} onClose={() => setOpen(false)}>
      <form onSubmit={(event) => { event.preventDefault(); setSaving(true) }}>
        <label>Shares <input defaultValue="12" /></label>
        <div className="form-inset-foot">
          {plainSave
            ? <button type="submit">Add exception</button>
            : <BusyButton type="submit" className="button button-primary" busy={saving} successLabel="Added">Add exception</BusyButton>}
        </div>
      </form>
    </Dialog>
  )
}

let api: ReturnType<typeof useDetailPanel> = null
function Capture() {
  const value = useDetailPanel()
  useLayoutEffect(() => {
    api = value
  })
  return null
}

const layer = () => document.querySelector('.dialog-layer') as HTMLElement | null
const copy = () => layer()?.querySelector(':scope > .dialog') as HTMLElement | null
const content = () => document.querySelector('.detail-layout-content') as HTMLElement

function withAnimations(run: () => void) {
  Object.defineProperty(HTMLElement.prototype, 'animate', { value: () => ({}), configurable: true, writable: true })
  try {
    run()
  } finally {
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
  }
}

function saveAndLand(props: Parameters<typeof NewException>[0] = {}) {
  const view = render(<DetailPanelProvider><Capture /><NewException {...props} /></DetailPanelProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Add exception' }))
  act(() => land())
  return view
}

describe('the success beat on the exit copy (provider + <Dialog>)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it('holds the copy still while its Save says it saved, the page live and the dialog gone at once', () => {
    withAnimations(() => {
      saveAndLand()
      // The dialog itself is gone: no role, the page live — only what the reader sees lingers.
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(content().hasAttribute('inert')).toBe(false)
      const ghost = layer() as HTMLElement
      expect(ghost.className).toBe('dialog-layer is-beating')
      expect(ghost.getAttribute('aria-hidden')).toBe('true')
      // It takes a press; the copy inside never does.
      expect(ghost.hasAttribute('inert')).toBe(false)
      expect(copy()?.hasAttribute('inert')).toBe(true)
      expect(copy()?.classList.contains('is-beat')).toBe(true)
      expect(copy()?.classList.contains('is-leaving')).toBe(false)
      const button = copy()?.querySelector('.busy-button.is-success') as HTMLElement
      expect(button.querySelector('.busy-button-label')?.textContent).toBe('Added')
      // No dialog is open — the caret has gone back — but one is still shown: the copy (spec §2.2). What the reader
      // sees land, a held row's reveal and flash, waits for it.
      expect(api?.dialogOpen).toBe(false)
      expect(api?.dialogShown).toBe(true)
    })
  })

  it('fades after the beat, and is gone after the fade — beat + fast + 50 at the latest', () => {
    withAnimations(() => {
      saveAndLand()
      act(() => { vi.advanceTimersByTime(MOTION_MS.beat - 1) })
      expect(copy()?.classList.contains('is-beat')).toBe(true)
      act(() => { vi.advanceTimersByTime(1) })
      expect(layer()?.className).toBe('dialog-layer is-leaving is-beating')
      expect(copy()?.classList.contains('is-leaving')).toBe(true)
      expect(copy()?.classList.contains('is-beat')).toBe(false)
      act(() => { vi.advanceTimersByTime(MOTION_MS.fast + 49) })
      expect(layer()).not.toBeNull()
      act(() => { vi.advanceTimersByTime(1) })
      expect(layer()).toBeNull()
      expect(api?.dialogShown).toBe(false)
    })
  })

  it('goes at the end of its fade, as every exit copy does', () => {
    withAnimations(() => {
      saveAndLand()
      // The copy's own descendants animate too (the check, the spinner): their ends are not the copy's.
      fireEvent.animationEnd(copy()?.querySelector('.busy-check') as Element)
      expect(layer()).not.toBeNull()
      act(() => { vi.advanceTimersByTime(MOTION_MS.beat) })
      fireEvent.animationEnd(copy() as HTMLElement)
      expect(layer()).toBeNull()
    })
  })

  it('skips to the fade on a press, which goes no further — not even a caret move', () => {
    withAnimations(() => {
      saveAndLand()
      const backdrop = layer()?.querySelector('.dialog-backdrop') as HTMLElement
      fireEvent.pointerDown(backdrop)
      expect(copy()?.classList.contains('is-leaving')).toBe(true)
      // The press's mousedown is cancelled, so the caret stays where the provider returned it.
      expect(fireEvent.mouseDown(backdrop)).toBe(false)
      // Still taking presses until it goes.
      expect(layer()?.classList.contains('is-beating')).toBe(true)
      act(() => { vi.advanceTimersByTime(MOTION_MS.fast + 50) })
      expect(layer()).toBeNull()
    })
  })

  it('skips to the fade on Escape, and claims it — the dock beneath stays open', () => {
    withAnimations(() => {
      // The dock first (a dock that opens puts the dialogs away), then the page's dialog over it.
      const view = render(<DetailPanelProvider><Capture /><NewException shown={false} /></DetailPanelProvider>)
      act(() => api?.open({ id: 'assistant', title: 'Assistant', surface: 'dock', modal: false, content: <p>Chat</p> }))
      view.rerender(<DetailPanelProvider><Capture /><NewException /></DetailPanelProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Add exception' }))
      act(() => land())
      expect(copy()?.classList.contains('is-beat')).toBe(true)
      expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false)
      expect(copy()?.classList.contains('is-leaving')).toBe(true)
      expect(api?.dockId).toBe('assistant')
      // A second Escape, with the beat over, is the dock's again.
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(api?.dockId).toBeNull()
    })
  })

  it('skips to the fade on a navigation (Back, Forward)', () => {
    withAnimations(() => {
      saveAndLand()
      fireEvent(window, new PopStateEvent('popstate'))
      expect(copy()?.classList.contains('is-leaving')).toBe(true)
    })
  })

  // A push or a replace fires no popstate (§6.1, D38): a companion link, the palette, a page link reached by Tab.
  it('skips to the fade on a page change by push or replace — never on a search change on the same page', () => {
    withAnimations(() => {
      let go: (to: string, replace?: boolean) => void = () => {}
      function Navigator() {
        const navigate = useNavigate()
        useLayoutEffect(() => {
          go = (to, replace = false) => { void navigate(to, { replace }) }
        })
        return null
      }
      render(<MemoryRouter initialEntries={['/calendar']}><DetailPanelProvider><Capture /><Navigator /><NewException /></DetailPanelProvider></MemoryRouter>)
      fireEvent.click(screen.getByRole('button', { name: 'Add exception' }))
      act(() => land())
      expect(copy()?.classList.contains('is-beat')).toBe(true)
      // A landing's own replace on the page (the calendar's ?month=): the beat plays on.
      act(() => go('/calendar?month=2026-10', true))
      expect(copy()?.classList.contains('is-beat')).toBe(true)
      act(() => go('/guide'))
      expect(copy()?.classList.contains('is-leaving')).toBe(true)
    })
  })

  it.each([
    ['a close in a later commit than the save (Cancel after a refusal)', () => {
      render(<DetailPanelProvider><NewException /></DetailPanelProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Add exception' }))
      act(() => stopSaving())
      act(() => closeLater())
    }],
    ['a dialog whose page passes beat={false}', () => saveAndLand({ beat: false })],
    ['a Save that is no BusyButton', () => saveAndLand({ plainSave: true })],
    ['a dialog unmounted mid-save (a navigation)', () => {
      const view = render(<DetailPanelProvider><NewException /></DetailPanelProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Add exception' }))
      view.rerender(<DetailPanelProvider><NewException shown={false} /></DetailPanelProvider>)
    }],
  ])('plays no beat for %s: the plain fade', (_, close) => {
    withAnimations(() => {
      close()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(layer()?.className).toBe('dialog-layer is-leaving')
      expect(layer()?.hasAttribute('inert')).toBe(true)
      expect(copy()?.querySelector('.is-success')).toBeNull()
    })
  })

  it('under reduced motion shows the copy still for the beat, then removes it without a fade', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    withAnimations(() => {
      saveAndLand()
      expect(layer()?.className).toBe('dialog-layer is-beating')
      expect(copy()?.querySelector('.busy-button.is-success')).not.toBeNull()
      act(() => { vi.advanceTimersByTime(MOTION_MS.beat) })
      expect(layer()).toBeNull()
    })
  })

  it('under reduced motion keeps no copy for a close that is no beat, and a press ends a beat at once', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    withAnimations(() => {
      saveAndLand({ plainSave: true })
      expect(layer()).toBeNull()
      cleanup()
      saveAndLand()
      fireEvent.pointerDown(layer()?.querySelector('.dialog-backdrop') as HTMLElement)
      expect(layer()).toBeNull()
    })
  })

  it('makes way at once for a dialog that opens during the beat', () => {
    withAnimations(() => {
      saveAndLand()
      act(() => api?.open({ id: 'next', title: 'Spending', content: <p>Spending body</p> }))
      expect(document.querySelectorAll('.dialog-layer')).toHaveLength(1)
      expect(document.querySelector('.is-beating')).toBeNull()
      expect(screen.getByRole('dialog', { name: 'Spending' })).toBeTruthy()
    })
  })
})

/** A manage card's add, run the way the Settings and Comp cards run one through useFormDialog: Save goes 'saving';
 *  the request answers and the page empties the form for the next entry; its list reloads; 'saved' closes the add. */
let answerAdd: () => void = () => {}
let refuseAdd: () => void = () => {}
let reloaded: () => void = () => {}
function NewAccount() {
  const formRef = useRef<HTMLFormElement>(null)
  const [name, setName] = useState('')
  const [status, setStatus] = useState<SaveStatusKind>('clean')
  const dialog = useFormDialog({ id: 'settings:account-form', formRef, editing: false, status, title: 'New account' })
  useLayoutEffect(() => {
    answerAdd = () => setName('')
    refuseAdd = () => setStatus('error')
    reloaded = () => setStatus('saved')
  })
  // Taken apart first, as the pages do: the hooks lint reads every member of a ref-carrying object as a ref.
  const { shown, dialogProps } = dialog
  return (
    <>
      <FormAddSlot inset={dialog} label="+ New account" />
      <Dialog {...dialogProps}>
        <form ref={formRef} hidden={!shown} onSubmit={(event) => { event.preventDefault(); setStatus('saving') }}>
          <label>Account name <input value={name} onChange={(event) => setName(event.target.value)} /></label>
          <BusyButton type="submit" className="button button-primary" busy={status === 'saving'}>Add account</BusyButton>
        </form>
      </Dialog>
    </>
  )
}

describe('the beat shows the form as it was submitted (review B)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  const nameBox = () => screen.getByLabelText('Account name') as HTMLInputElement
  const copiedName = () => (copy()?.querySelector('input') as HTMLInputElement | null)?.value ?? null
  const saidSaved = () => copy()?.querySelector('.busy-button.is-success .busy-button-label')?.textContent ?? null
  function openCard() {
    render(<DetailPanelProvider><Capture /><NewAccount /></DetailPanelProvider>)
    fireEvent.click(screen.getByRole('button', { name: '+ New account' }))
    return screen.getByRole('dialog', { name: 'New account' })
  }
  function typeAndSave(name: string) {
    fireEvent.change(nameBox(), { target: { value: name } })
    fireEvent.click(screen.getByRole('button', { name: 'Add account' }))
  }

  it('an add its page empties before its list reloads says "Saved" over what was typed, never over the emptied form', () => {
    withAnimations(() => {
      openCard()
      typeAndSave('Rainy-day fund')
      act(() => answerAdd())
      // The live dialog holds the emptied form while the list reloads.
      expect(nameBox().value).toBe('')
      expect(screen.getByRole('dialog', { name: 'New account' })).toBeTruthy()
      act(() => reloaded())
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(layer()?.className).toBe('dialog-layer is-beating')
      expect(copiedName()).toBe('Rainy-day fund')
      expect(saidSaved()).toBe('Saved')
    })
  })

  it("shows the form of the save that closed it: a refused save's copy is dropped, and the next save takes its own", () => {
    withAnimations(() => {
      openCard()
      typeAndSave('Rainy')
      act(() => refuseAdd())
      typeAndSave('Rainy-day fund')
      act(() => answerAdd())
      act(() => reloaded())
      expect(copiedName()).toBe('Rainy-day fund')
      expect(saidSaved()).toBe('Saved')
    })
  })

  it('stands where the dialog stands as it closes, not where it stood as the save began', () => {
    withAnimations(() => {
      const live = openCard()
      // The frame's placement writes the section's top by script (2026-12-09 dialog polish spec §1.1).
      live.style.setProperty('--dialog-top', '96px')
      typeAndSave('Rainy-day fund')
      act(() => answerAdd())
      live.style.setProperty('--dialog-top', '140px')
      act(() => reloaded())
      expect(copy()?.style.getPropertyValue('--dialog-top')).toBe('140px')
      expect(copiedName()).toBe('Rainy-day fund')
    })
  })

  it('beats on the closing copy where no save was seen to begin — a dialog busy from its open', () => {
    withAnimations(() => {
      render(<DetailPanelProvider><Capture /><NewException savingFromOpen /></DetailPanelProvider>)
      act(() => land())
      expect(layer()?.className).toBe('dialog-layer is-beating')
      expect(copy()?.querySelector('.busy-button.is-success .busy-button-label')?.textContent).toBe('Added')
    })
  })

  it('copies nothing as a save begins where no exit copy is ever drawn (no Web Animations)', () => {
    const snapshots = vi.spyOn(HTMLElement.prototype, 'cloneNode')
    try {
      openCard()
      typeAndSave('Rainy-day fund')
      expect(snapshots).not.toHaveBeenCalled()
      act(() => answerAdd())
      act(() => reloaded())
      expect(layer()).toBeNull()
    } finally {
      snapshots.mockRestore()
    }
  })
})
