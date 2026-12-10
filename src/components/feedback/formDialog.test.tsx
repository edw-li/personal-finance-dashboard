import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { StrictMode, useLayoutEffect, useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dialog from '../dialog/Dialog'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { installRealisticFocus, pressDown, pressLikeABrowser, pressUp } from '../../testing/realisticFocus'
import { ConfirmProvider } from './confirm'
import { FormAddSlot, FormInsetClose } from './FormAddSlot'
import { useFormDialog } from './useFormDialog'
import type { SaveStatusKind } from './useSaveState'

// Browser focus rules (review decision I7): a parked field, or the page under a dialog, refuses the caret.
let restoreFocus: () => void = () => {}
beforeEach(() => { restoreFocus = installRealisticFocus() })
afterEach(() => {
  cleanup()
  restoreFocus()
  vi.restoreAllMocks()
})

interface CardProps {
  rows?: string[]
  /** Stands in for the form's saveState.status. */
  status?: SaveStatusKind
  initiallyOpen?: boolean
  focusOnOpen?: string
  stayOpenAfterAdd?: boolean
  onOpen?: () => void
  /** The page's Cancel declines (a page that holds its edit for a reason of its own). */
  vetoCancel?: boolean
  /** The page lands on the saved row's Edit in a layout effect declared BEFORE the hook. */
  landOnSaved?: boolean
  /** The slot renders AFTER the dialog: its ref is still empty when a dialog open at mount opens. */
  slotAfter?: boolean
  /** The page's Cancel puts the caret back on the row's Edit — at once, in the handler, or from an
   *  effect of the commit that ends the edit (review I-3). */
  cancelLands?: 'now' | 'effect'
  /** The page passes no onCancelEdit: its edit ends only by its own Save or Cancel. */
  noCancel?: boolean
  /** Edit loads the row into the draft, as a page's Edit does. */
  loadsRow?: boolean
  /** The page resets its form in the commit that ends the add or the edit — its save's success, its
   *  Cancel — as the Settings forms do (review round 2, A). */
  resetsDraft?: boolean
  /** The page passes its own dirty, as the manage cards do: the draft differs from what Edit loaded (or,
   *  adding, from empty). Use with loadsRow. Without it the hook reads `status` (2026-12-09 polish §4.2). */
  tracksDirty?: boolean
}

/** A manage card in miniature, wired the way Phase 2 wires one: the list, its "+ New card" slot, and
 *  the add/edit form inside <Dialog {...dialogProps}>, keeping its own `hidden` (review decision C7).
 *  Edit opens a row; the form's submit ends an edit the way a page's save does. */
function Card({
  rows = ['Visa', 'Amex'],
  status = 'clean',
  initiallyOpen,
  focusOnOpen,
  stayOpenAfterAdd,
  onOpen,
  vetoCancel = false,
  landOnSaved = false,
  slotAfter = false,
  cancelLands,
  noCancel = false,
  loadsRow = false,
  resetsDraft = false,
  tracksDirty = false,
}: CardProps) {
  const formRef = useRef<HTMLFormElement>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  // An add's save succeeds: the page resets its form in that very commit — the one that closes the dialog.
  const [statusSeen, setStatusSeen] = useState(status)
  if (statusSeen !== status) {
    setStatusSeen(status)
    if (resetsDraft && status === 'saved' && editing === null) setDraft('')
  }
  // The page's own end of an edit, its Save or its Cancel: the form resets in the same commit.
  const endEdit = () => {
    setEditing(null)
    if (resetsDraft) setDraft('')
  }
  // A Cancel's landing, from a layout effect of the commit that ends the edit: the dialog let go of the
  // page in that commit's mutation phase, so the page is live by now.
  const [landing, setLanding] = useState<string | null>(null)
  useLayoutEffect(() => {
    if (landing !== null) document.querySelector<HTMLElement>(`[data-edit="${landing}"]`)?.focus()
  }, [landing])
  // The earliest a page can land after its add's save: a layout effect of the commit that saw 'saved',
  // declared before the hook — it finds the page live only if the dialog let go in that same commit.
  useLayoutEffect(() => {
    if (landOnSaved && status === 'saved') document.querySelector<HTMLElement>('[data-edit="Visa"]')?.focus()
  }, [landOnSaved, status])
  const dialog = useFormDialog({
    id: 'cards:card-form',
    formRef,
    editing: editing !== null,
    initiallyOpen,
    status,
    dirty: tracksDirty ? draft !== (editing ?? '') : undefined,
    stayOpenAfterAdd,
    title: editing === null ? 'New card' : 'Edit card',
    subtitle: editing === null ? 'Lands at the end of the list' : undefined,
    size: 'l',
    onCancelEdit: noCancel ? undefined : () => {
      if (vetoCancel) return
      endEdit()
      if (cancelLands === 'now') document.querySelector<HTMLElement>(`[data-edit="${editing}"]`)?.focus()
      if (cancelLands === 'effect') setLanding(editing)
    },
    focusOnOpen,
  })
  return (
    <>
      <ul>
        {rows.map((row) => (
          <li key={row}>
            {row}
            <button type="button" data-edit={row} onClick={() => {
              setEditing(row)
              if (loadsRow) setDraft(row)
            }}>
              Edit {row}
            </button>
          </li>
        ))}
      </ul>
      {!slotAfter && <FormAddSlot inset={dialog} label="+ New card" draftKept={draft !== '' && editing === null} onOpen={onOpen} />}
      <Dialog {...dialog.dialogProps}>
        <form
          ref={formRef}
          aria-label="Card form"
          className="form-inset"
          hidden={!dialog.shown}
          onSubmit={(event) => {
            event.preventDefault()
            endEdit()
          }}
        >
          <input aria-label="Card name" value={draft} onChange={(event) => setDraft(event.target.value)} />
          <input id="card-limit" aria-label="Card limit" />
          <div className="form-inset-foot">
            <button type="submit">Save card</button>
            {editing !== null && <button type="button" onClick={endEdit}>Cancel</button>}
            <FormInsetClose inset={dialog} what="new card" />
          </div>
        </form>
      </Dialog>
      {slotAfter && <FormAddSlot inset={dialog} label="+ New card" draftKept={draft !== '' && editing === null} onOpen={onOpen} />}
    </>
  )
}

function renderCard(props: CardProps = {}) {
  const view = render(<DetailPanelProvider><Card {...props} /></DetailPanelProvider>)
  return (next: CardProps) => view.rerender(<DetailPanelProvider><Card {...next} /></DetailPanelProvider>)
}

/** With the ConfirmProvider the app has above the provider (App.tsx): an unsaved close asks through it. */
function renderAsking(props: CardProps = {}) {
  const view = render(<ConfirmProvider><DetailPanelProvider><Card {...props} /></DetailPanelProvider></ConfirmProvider>)
  return (next: CardProps) =>
    view.rerender(<ConfirmProvider><DetailPanelProvider><Card {...next} /></DetailPanelProvider></ConfirmProvider>)
}

// No jest-dom: visibility is the `hidden` property, the holder is `.dialog-holder`, focus is
// document.activeElement. The parked form is hidden, so its fields are found by selector.
const form = () => document.querySelector<HTMLFormElement>('form[aria-label="Card form"]')!
const nameBox = () => document.querySelector<HTMLInputElement>('input[aria-label="Card name"]')!
const slot = () => screen.getByRole('button', { name: /^\+ New card/ })
const dialogOf = (name: string) => screen.getByRole('dialog', { name })
const noDialog = () => expect(screen.queryByRole('dialog')).toBeNull()
const parked = () => form().closest('.dialog-holder') !== null
const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
const backdrop = () => document.querySelector('.dialog-layer > .dialog-backdrop') as HTMLElement
const pressBackdrop = () => {
  fireEvent.pointerDown(backdrop())
  fireEvent.click(backdrop())
}
const headerClose = (name: string) => within(dialogOf(name)).getByRole('button', { name: 'Close' })
const question = () => screen.queryByRole('alertdialog', { name: 'Discard your changes?' })
const keepEditing = () => fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
const discard = () => fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
/** The question's answer lands through a promise. */
const answered = () => act(async () => {})
/** jsdom has no Web Animations; the provider keeps an exit copy only where `animate` exists. */
function withAnimations(run: () => void) {
  Object.defineProperty(HTMLElement.prototype, 'animate', { value: () => ({}), configurable: true, writable: true })
  try {
    run()
  } finally {
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
  }
}
/** The form as the exit copy shows it: in the fading copy, drawn (no `hidden` up its tree). */
function formInGhost(): HTMLFormElement {
  const ghost = document.querySelector('.dialog.is-leaving') as HTMLElement
  const copy = ghost.querySelector('form') as HTMLFormElement
  expect(copy.closest('[hidden]')).toBeNull()
  return copy
}

describe('useFormDialog — the batch-2 inset contract as a dialog (spec §3.3, §10.1)', () => {
  it('starts closed even over an empty list (D10): the form parked and hidden, the slot offered as a dialog trigger', () => {
    renderCard({ rows: [] })
    noDialog()
    expect(form().hidden).toBe(true)
    expect(parked()).toBe(true)
    expect(slot().parentElement!.hidden).toBe(false)
    expect(slot().getAttribute('aria-haspopup')).toBe('dialog')
    expect([...slot().classList]).toEqual(['button', 'form-add'])
    expect(slot().getAttribute('type')).toBe('button')
    expect(slot().parentElement!.className).toBe('form-add-row')
  })

  it('opens from the slot: titled and sized, the same form in the body, its first field holding the caret, the slot still in place', () => {
    renderCard()
    const before = form()
    fireEvent.click(slot())
    const dialog = dialogOf('New card')
    expect(dialog.classList.contains('dialog-l')).toBe(true)
    expect(dialog.querySelector('.dialog-subtitle')?.textContent).toBe('Lands at the end of the list')
    expect(form()).toBe(before)
    expect(form().closest('.dialog-body')).not.toBeNull()
    expect(form().hidden).toBe(false)
    expect(document.activeElement).toBe(nameBox())
    // The slot no longer hides while its form shows (spec §3.3, "The slot").
    expect(slot().parentElement!.hidden).toBe(false)
  })

  it('puts the caret on focusOnOpen, and runs the page reveal once the dialog is open', () => {
    const onOpen = vi.fn(() => {
      expect(dialogOf('New card')).toBeTruthy()
    })
    renderCard({ focusOnOpen: '#card-limit', onOpen })
    fireEvent.click(slot())
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(document.getElementById('card-limit'))
  })

  it('Close puts it away with the draft kept, the caret on the slot, and the same draft back on the next open', () => {
    renderCard()
    fireEvent.click(slot())
    fireEvent.change(nameBox(), { target: { value: 'Travel card' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close the new card form' }))
    noDialog()
    expect(form().hidden).toBe(true)
    expect(parked()).toBe(true)
    expect(slot().textContent).toBe('+ New card · draft kept')
    expect(document.activeElement).toBe(slot())
    fireEvent.click(slot())
    expect(nameBox().value).toBe('Travel card')
  })

  // Review round 2, B: the opening focus selects a text field's text, as revealEditor did when the form
  // was inline — the first keystroke replaces a kept draft or the name an Edit loaded.
  it("selects the text of the field it opens on: a kept draft, when the add opens again", () => {
    renderCard()
    fireEvent.click(slot())
    fireEvent.change(nameBox(), { target: { value: 'Travel card' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close the new card form' }))
    fireEvent.click(slot())
    expect(document.activeElement).toBe(nameBox())
    expect([nameBox().selectionStart, nameBox().selectionEnd]).toEqual([0, 'Travel card'.length])
  })

  it("selects the text of the field it opens on: the row's name an Edit loaded", () => {
    renderCard({ loadsRow: true })
    fireEvent.click(screen.getByRole('button', { name: 'Edit Visa' }))
    expect(document.activeElement).toBe(nameBox())
    expect([nameBox().selectionStart, nameBox().selectionEnd]).toEqual([0, 'Visa'.length])
  })

  it('Escape and × in add mode put it away the same way', () => {
    renderCard()
    fireEvent.click(slot())
    escape()
    noDialog()
    expect(parked()).toBe(true)
    expect(document.activeElement).toBe(slot())
    fireEvent.click(slot())
    fireEvent.click(within(dialogOf('New card')).getByRole('button', { name: 'Close' }))
    noDialog()
    expect(document.activeElement).toBe(slot())
  })

  it("shows an edit without Close; × and Escape run the page's Cancel, and the dialog leaves when the edit ends", () => {
    renderCard()
    fireEvent.click(screen.getByRole('button', { name: 'Edit Visa' }))
    const dialog = dialogOf('Edit card')
    expect(within(dialog).queryByRole('button', { name: 'Close the new card form' })).toBeNull()
    escape()
    noDialog()
    expect(parked()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Edit Amex' }))
    fireEvent.click(within(dialogOf('Edit card')).getByRole('button', { name: 'Close' }))
    noDialog()
  })

  it('keeps an edit whose Cancel declines, the very same dialog, without a flicker (I5)', () => {
    renderCard({ vetoCancel: true })
    fireEvent.click(screen.getByRole('button', { name: 'Edit Visa' }))
    const dialog = dialogOf('Edit card')
    escape()
    expect(dialogOf('Edit card')).toBe(dialog)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(dialogOf('Edit card')).toBe(dialog)
  })

  // Review I-3: a page-owned dialog stays, and the page under it stays inert, until the page ends the
  // edit — its onCancelEdit runs under the scrim. A landing waits for the commit that ends the edit.
  it("lands a Cancel's focus from an effect of the commit that ends the edit: the page is live by then (I-3)", () => {
    renderCard({ cancelLands: 'effect' })
    fireEvent.click(screen.getByRole('button', { name: 'Edit Visa' }))
    escape()
    noDialog()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Visa' }))
  })

  it('never lands a focus its Cancel moves at once, under the scrim: the caret goes back to the slot (I-3)', () => {
    renderCard({ cancelLands: 'now' })
    fireEvent.click(screen.getByRole('button', { name: 'Edit Visa' }))
    escape()
    noDialog()
    expect(document.activeElement).toBe(slot())
  })

  it('quiets × in an edit its page gives no cancel to, the house way, and holds Escape and the dim (M-2)', () => {
    renderCard({ noCancel: true })
    // Adding needs no page cancel: × speaks.
    fireEvent.click(slot())
    expect(within(dialogOf('New card')).getByRole('button', { name: 'Close' }).getAttribute('aria-disabled')).toBeNull()
    escape()
    noDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Edit Visa' }))
    const dialog = dialogOf('Edit card')
    const close = within(dialog).getByRole('button', { name: 'Close' })
    expect(close.getAttribute('aria-disabled')).toBe('true')
    expect((close as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(close)
    escape()
    pressBackdrop()
    expect(dialogOf('Edit card')).toBe(dialog)
    // The page's own Save still ends it.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save card' }))
    noDialog()
  })

  it("closes an edit's dialog once the page ends the edit (its save)", () => {
    renderCard()
    fireEvent.click(screen.getByRole('button', { name: 'Edit Visa' }))
    fireEvent.click(within(dialogOf('Edit card')).getByRole('button', { name: 'Save card' }))
    noDialog()
    expect(parked()).toBe(true)
    expect(document.activeElement).toBe(slot())
  })

  // 2026-12-09 polish D33 (replacing D6): the dim closes a form as Escape does — never while its save runs.
  it('holds ×, Escape, Close and the dim while its own save is in flight; refused, the dim puts the add away, its draft kept (D33)', () => {
    const rerender = renderCard()
    fireEvent.click(slot())
    fireEvent.change(nameBox(), { target: { value: 'Travel card' } })
    const footClose = () => screen.getByRole('button', { name: 'Close the new card form' })
    footClose().focus()
    rerender({ status: 'saving' })
    // Quiet the house way, never natively disabled (BusyButton's contract): a disabled button drops
    // the focus it holds, so a caret left on Close stays there, and the press is swallowed instead.
    expect(footClose().getAttribute('aria-disabled')).toBe('true')
    expect((footClose() as HTMLButtonElement).disabled).toBe(false)
    expect(document.activeElement).toBe(footClose())
    escape()
    fireEvent.click(within(dialogOf('New card')).getByRole('button', { name: 'Close' }))
    fireEvent.click(footClose())
    pressBackdrop()
    expect(dialogOf('New card')).toBeTruthy()
    rerender({ status: 'error' })
    // The hold lets go with the save: Close speaks again, and the dim puts the form away onto the slot —
    // asking nothing, as an add keeps its draft (rendered bare: a question here would throw).
    expect(footClose().getAttribute('aria-disabled')).toBeNull()
    pressBackdrop()
    noDialog()
    expect(document.activeElement).toBe(slot())
    expect(slot().textContent).toBe('+ New card · draft kept')
  })

  it("closes on an add's successful save, the caret back on the slot (D15)", () => {
    const rerender = renderCard()
    fireEvent.click(slot())
    rerender({ status: 'saving' })
    rerender({ status: 'saved' })
    noDialog()
    expect(form().hidden).toBe(true)
    expect(parked()).toBe(true)
    expect(document.activeElement).toBe(slot())
  })

  it('stays open on a refused save, and only saving → saved closes it', () => {
    // "Saved ✓" still showing from an earlier save when the dialog opens again.
    const rerender = renderCard({ status: 'saved' })
    fireEvent.click(slot())
    rerender({ status: 'dirty' })
    // The draft typed back to what was saved: the same 'saved', but no save ran.
    rerender({ status: 'saved' })
    expect(dialogOf('New card')).toBeTruthy()
    rerender({ status: 'saving' })
    rerender({ status: 'error' })
    expect(dialogOf('New card')).toBeTruthy()
  })

  it('stays open after an add with stayOpenAfterAdd, for the next entry (Vest exceptions)', () => {
    const rerender = renderCard({ stayOpenAfterAdd: true })
    fireEvent.click(slot())
    rerender({ stayOpenAfterAdd: true, status: 'saving' })
    rerender({ stayOpenAfterAdd: true, status: 'saved' })
    expect(dialogOf('New card')).toBeTruthy()
  })

  it("lets go in the commit that saw the save: the page's own landing there finds the page live and keeps the caret", () => {
    const rerender = renderCard({ landOnSaved: true })
    fireEvent.click(slot())
    rerender({ landOnSaved: true, status: 'saving' })
    rerender({ landOnSaved: true, status: 'saved' })
    noDialog()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Visa' }))
  })

  it('hands the caret back to a slot rendered after it, when it opened at mount (I-2: returnTo read as it closes)', () => {
    renderCard({ initiallyOpen: true, slotAfter: true })
    expect(dialogOf('New card')).toBeTruthy()
    escape()
    noDialog()
    expect(document.activeElement).toBe(slot())
  })

  it("mounts open with initiallyOpen, focusOnOpen's field holding the caret (Paycheck's Apply)", () => {
    renderCard({ initiallyOpen: true, focusOnOpen: '#card-limit' })
    expect(dialogOf('New card')).toBeTruthy()
    expect(document.activeElement).toBe(document.getElementById('card-limit'))
  })

  // Review I-1: the page closes these itself, and in that same commit the form takes `hidden={!shown}`
  // (C7) before the entry's close runs — a copy taken then was a header over an empty body.
  describe('the exit copy (review I-1)', () => {
    it("fades the form itself, draft and all, when the foot's Close puts it away", () => {
      withAnimations(() => {
        renderCard()
        fireEvent.click(slot())
        fireEvent.change(nameBox(), { target: { value: 'Travel card' } })
        fireEvent.click(screen.getByRole('button', { name: 'Close the new card form' }))
        noDialog()
        expect((formInGhost().querySelector('input') as HTMLInputElement).value).toBe('Travel card')
      })
    })

    it("fades the form itself on an add's successful save (D15)", () => {
      withAnimations(() => {
        const rerender = renderCard()
        fireEvent.click(slot())
        fireEvent.change(nameBox(), { target: { value: 'Travel card' } })
        rerender({ status: 'saving' })
        rerender({ status: 'saved' })
        noDialog()
        expect((formInGhost().querySelector('input') as HTMLInputElement).value).toBe('Travel card')
      })
    })

    // Review round 2, A: the page resets its form in the commit that closes the dialog. The copy is taken
    // before that commit touches the DOM (<Dialog>'s ExitCopy), so it holds the values the reader saw.
    it("still shows the saved value when the page resets the form in the closing commit: an add's save (D15)", () => {
      withAnimations(() => {
        const rerender = renderCard({ resetsDraft: true })
        fireEvent.click(slot())
        fireEvent.change(nameBox(), { target: { value: 'Travel card' } })
        rerender({ resetsDraft: true, status: 'saving' })
        rerender({ resetsDraft: true, status: 'saved' })
        noDialog()
        // The page's form is reset: no draft is kept…
        expect(slot().textContent).toBe('+ New card')
        // …and the fading copy still shows what was saved.
        expect((formInGhost().querySelector('input') as HTMLInputElement).value).toBe('Travel card')
      })
    })

    it.each([
      ['its Save', () => fireEvent.click(within(dialogOf('Edit card')).getByRole('button', { name: 'Save card' }))],
      ['its own Cancel', () => fireEvent.click(within(dialogOf('Edit card')).getByRole('button', { name: 'Cancel' }))],
      ["Escape, answered by the page's Cancel", () => escape()],
    ])('still shows the typed value when the page resets the form as %s ends an edit', (_, end) => {
      withAnimations(() => {
        renderCard({ loadsRow: true, resetsDraft: true })
        fireEvent.click(screen.getByRole('button', { name: 'Edit Visa' }))
        fireEvent.change(nameBox(), { target: { value: 'Visa Signature' } })
        end()
        noDialog()
        expect(slot().textContent).toBe('+ New card')
        expect((formInGhost().querySelector('input') as HTMLInputElement).value).toBe('Visa Signature')
      })
    })
  })

  // 2026-12-09 dialog polish spec §4.1, §4.2 (D33–D35): the dim closes a form as Escape does, and a reader's
  // close of an edit with changes asks "Discard your changes?" first. An add never asks: its draft is kept.
  describe('closing from the dim, and the discard question (D33–D35)', () => {
    it('closes an untouched form from the dim, asking nothing: an add, and an edit left as it loaded', () => {
      renderAsking({ loadsRow: true, tracksDirty: true })
      fireEvent.click(slot())
      pressBackdrop()
      noDialog()
      expect(question()).toBeNull()
      expect(parked()).toBe(true)
      expect(document.activeElement).toBe(slot())
      fireEvent.click(screen.getByRole('button', { name: 'Edit Visa' }))
      expect(dialogOf('Edit card')).toBeTruthy()
      pressBackdrop()
      noDialog()
      expect(question()).toBeNull()
    })

    it('puts an add away from the dim with its draft kept, asking nothing though the page calls it dirty (D9)', () => {
      renderAsking({ tracksDirty: true })
      fireEvent.click(slot())
      fireEvent.change(nameBox(), { target: { value: 'Travel card' } })
      pressBackdrop()
      noDialog()
      expect(question()).toBeNull()
      expect(slot().textContent).toBe('+ New card · draft kept')
      expect(document.activeElement).toBe(slot())
      fireEvent.click(slot())
      expect(nameBox().value).toBe('Travel card')
    })

    it("asks before the dim throws an edit's changes away; Discard runs the page's Cancel, which resets the form", async () => {
      renderAsking({ loadsRow: true, tracksDirty: true, resetsDraft: true })
      fireEvent.click(screen.getByRole('button', { name: 'Edit Visa' }))
      fireEvent.change(nameBox(), { target: { value: 'Visa Signature' } })
      pressBackdrop()
      expect(question()).toBeTruthy()
      expect(dialogOf('Edit card')).toBeTruthy()
      discard()
      await answered()
      expect(question()).toBeNull()
      noDialog()
      expect(nameBox().value).toBe('')
      expect(slot().textContent).toBe('+ New card')
    })

    it('Keep editing keeps the edit as typed, the caret back in the field it left', async () => {
      renderAsking({ loadsRow: true, tracksDirty: true, resetsDraft: true })
      fireEvent.click(screen.getByRole('button', { name: 'Edit Visa' }))
      fireEvent.change(nameBox(), { target: { value: 'Visa Signature' } })
      expect(document.activeElement).toBe(nameBox())
      escape()
      expect(question()).toBeTruthy()
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep editing' }))
      keepEditing()
      await answered()
      expect(question()).toBeNull()
      expect(dialogOf('Edit card')).toBeTruthy()
      expect(nameBox().value).toBe('Visa Signature')
      expect(document.activeElement).toBe(nameBox())
    })

    it('Escape answers Keep editing; a press on the dim while it asks answers it too, and closes nothing', async () => {
      renderAsking({ loadsRow: true, tracksDirty: true })
      fireEvent.click(screen.getByRole('button', { name: 'Edit Visa' }))
      fireEvent.change(nameBox(), { target: { value: 'Visa Signature' } })
      expect(document.activeElement).toBe(nameBox())
      // The ×, pressed as a browser presses it: its mousedown takes the caret out of the field. Keep editing
      // hands it back to the field all the same — the last place it stood in the dialog's body.
      pressLikeABrowser(headerClose('Edit card'))
      expect(question()).toBeTruthy()
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' })
      await answered()
      expect(question()).toBeNull()
      expect(dialogOf('Edit card')).toBeTruthy()
      expect(document.activeElement).toBe(nameBox())
      pressBackdrop()
      expect(question()).toBeTruthy()
      // The press's two halves, with the answer landing between them as a browser lets it.
      pressDown(backdrop())
      await answered()
      pressUp(backdrop())
      await answered()
      expect(question()).toBeNull()
      expect(dialogOf('Edit card')).toBeTruthy()
      expect(nameBox().value).toBe('Visa Signature')
      expect(document.activeElement).toBe(nameBox())
    })

    it('asks nothing while its save is in flight: ×, Escape and the dim all hold (§4.4)', () => {
      const rerender = renderAsking({ loadsRow: true, tracksDirty: true })
      fireEvent.click(screen.getByRole('button', { name: 'Edit Visa' }))
      fireEvent.change(nameBox(), { target: { value: 'Visa Signature' } })
      rerender({ loadsRow: true, tracksDirty: true, status: 'saving' })
      escape()
      fireEvent.click(headerClose('Edit card'))
      pressBackdrop()
      expect(question()).toBeNull()
      expect(dialogOf('Edit card')).toBeTruthy()
    })

    it("reads an edit's status without a dirty of the page's own: 'dirty' and a refusal ask, 'clean' does not", async () => {
      const rerender = renderAsking()
      fireEvent.click(screen.getByRole('button', { name: 'Edit Visa' }))
      for (const status of ['dirty', 'error'] as const) {
        rerender({ status })
        escape()
        expect(question(), status).toBeTruthy()
        keepEditing()
        await answered()
        expect(dialogOf('Edit card')).toBeTruthy()
      }
      rerender({ status: 'clean' })
      escape()
      expect(question()).toBeNull()
      noDialog()
    })

    it("takes the page's own dirty over its status: a refused save of an edit typed back to its loaded value asks nothing", () => {
      const rerender = renderAsking({ loadsRow: true, tracksDirty: true })
      fireEvent.click(screen.getByRole('button', { name: 'Edit Visa' }))
      fireEvent.change(nameBox(), { target: { value: 'Visa Signature' } })
      fireEvent.change(nameBox(), { target: { value: 'Visa' } })
      rerender({ loadsRow: true, tracksDirty: true, status: 'error' })
      escape()
      expect(question()).toBeNull()
      noDialog()
    })
  })

  it("survives StrictMode's double mount: initiallyOpen opens one dialog with its caret, and Close parks the form", () => {
    render(<StrictMode><DetailPanelProvider><Card initiallyOpen focusOnOpen="#card-limit" /></DetailPanelProvider></StrictMode>)
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(document.activeElement).toBe(document.getElementById('card-limit'))
    fireEvent.click(screen.getByRole('button', { name: 'Close the new card form' }))
    noDialog()
    expect(parked()).toBe(true)
    expect(document.activeElement).toBe(slot())
  })
})
