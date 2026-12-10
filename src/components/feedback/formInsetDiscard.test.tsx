import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AmountInput from '../AmountInput'
import DetailPanelProvider from '../details/DetailPanelProvider'
import Dialog from '../dialog/Dialog'
import { installRealisticFocus } from '../../testing/realisticFocus'
import { FormAddSlot, FormInsetClose, FormInsetDiscard } from './FormAddSlot'
import { useFormDialog } from './useFormDialog'
import type { SaveStatusKind } from './useSaveState'

// Browser focus rules (2026-12-09 dialog surfaces, review decision I7): a parked field, or the page under a
// dialog, refuses the caret here as it does in a browser.
let restoreFocus: () => void = () => {}
beforeEach(() => { restoreFocus = installRealisticFocus() })
afterEach(() => {
  cleanup()
  restoreFocus()
  vi.restoreAllMocks()
})

interface CardProps {
  /** Stands in for the form's saveState.status. */
  status?: SaveStatusKind
  focusOnOpen?: string
  /** Called as the page's reset runs. */
  onDiscard?: () => void
  /** The value the name box holds each time it takes the caret. */
  seenAtFocus?: string[]
  /** An add's save keeps the dialog open for the next entry (Vest exceptions). */
  stayOpenAfterAdd?: boolean
  /** A field the page's reset puts the caret in before its own state lands (the credit cards' resetForm). */
  resetFocuses?: string
}

/** A manage card in miniature (formDialog.test.tsx's), wired as the eight manage cards wire Discard draft:
 *  the slot says "draft kept" for the same draft the foot's Discard draft throws away. The name box is a
 *  plain field, the limit an AmountInput, which writes its text as it blurs. */
function Card({ status = 'clean', focusOnOpen, onDiscard, seenAtFocus, stayOpenAfterAdd, resetFocuses }: CardProps) {
  const formRef = useRef<HTMLFormElement>(null)
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const [limit, setLimit] = useState('')
  const draft = !editing && (name !== '' || limit !== '')
  const dialog = useFormDialog({
    id: 'cards:card-form',
    formRef,
    editing,
    status,
    title: editing ? 'Edit card' : 'New card',
    onCancelEdit: () => {
      setEditing(false)
      setName('')
    },
    focusOnOpen,
    stayOpenAfterAdd,
  })
  // The page's own empty form: what its successful add ends on.
  const reset = () => {
    onDiscard?.()
    if (resetFocuses !== undefined) document.querySelector<HTMLElement>(resetFocuses)?.focus()
    setName('')
    setLimit('')
  }
  return (
    <>
      <button type="button" onClick={() => { setEditing(true); setName('Visa') }}>
        Edit Visa
      </button>
      <FormAddSlot inset={dialog} label="+ New card" draftKept={draft} />
      {/* The page's own add landing while its reload still runs (AccountsCard's): the form empties, and
          the status — a prop here — stays saving. Pressed with fireEvent alone, it moves no caret. */}
      <button type="button" onClick={() => { setName(''); setLimit('') }}>The add lands</button>
      <Dialog {...dialog.dialogProps}>
        <form ref={formRef} aria-label="Card form" className="form-inset" hidden={!dialog.shown} onSubmit={(e) => e.preventDefault()}>
          <input
            aria-label="Card name"
            value={name}
            onFocus={(event) => seenAtFocus?.push(event.currentTarget.value)}
            onChange={(event) => setName(event.target.value)}
          />
          <AmountInput id="card-limit" aria-label="Card limit" value={limit} onValueChange={setLimit} />
          <div className="form-inset-foot">
            <button type="submit">Save card</button>
            <FormInsetClose inset={dialog} what="new card" />
            <FormInsetDiscard inset={dialog} draft={draft} what="new card" onDiscard={reset} />
          </div>
        </form>
      </Dialog>
    </>
  )
}

function renderCard(props: CardProps = {}) {
  const view = render(<DetailPanelProvider><Card {...props} /></DetailPanelProvider>)
  return (next: CardProps) => view.rerender(<DetailPanelProvider><Card {...next} /></DetailPanelProvider>)
}

const slot = () => screen.getByRole('button', { name: /^\+ New card/ })
const nameBox = () => document.querySelector<HTMLInputElement>('input[aria-label="Card name"]')!
const limitBox = () => document.getElementById('card-limit') as HTMLInputElement
const newCard = () => screen.getByRole('dialog', { name: 'New card' })
const discardButton = () => within(newCard()).queryByRole('button', { name: 'Discard draft — new card' })
/** A browser's click focuses the button it lands on; jsdom's does not. */
const press = (button: HTMLElement) => {
  button.focus()
  fireEvent.click(button)
}

describe('FormInsetDiscard — "Discard draft" in an add form (2026-12-09 dialog polish spec §5)', () => {
  it('shows only while the add form holds a draft, named for the form it empties, after Close', () => {
    renderCard()
    fireEvent.click(slot())
    expect(discardButton()).toBeNull()

    fireEvent.change(nameBox(), { target: { value: 'Travel card' } })
    const discard = discardButton()!
    expect(discard.textContent).toBe('Discard draft — new card')
    expect(discard.querySelector('.visually-hidden')?.textContent).toBe(' — new card')
    expect([...discard.classList]).toEqual(['button', 'busy-button'])
    expect(discard.getAttribute('type')).toBe('button')
    expect(discard.getAttribute('aria-disabled')).toBeNull()
    // The foot's order: the submit, Close, then Discard draft.
    const foot = newCard().querySelector('.form-inset-foot')!
    expect([...foot.querySelectorAll('button')].map((button) => button.textContent)).toEqual([
      'Save card', 'Close', 'Discard draft — new card',
    ])

    fireEvent.change(nameBox(), { target: { value: '' } })
    expect(discardButton()).toBeNull()
  })

  it('never shows in an edit, whatever its boxes hold', () => {
    renderCard()
    fireEvent.click(screen.getByRole('button', { name: 'Edit Visa' }))
    const edit = screen.getByRole('dialog', { name: 'Edit card' })
    expect(nameBox().value).toBe('Visa')
    fireEvent.change(nameBox(), { target: { value: 'Visa Signature' } })
    expect(within(edit).queryByRole('button', { name: /Discard draft/ })).toBeNull()
  })

  it("runs the page's reset, keeps the dialog open, and puts the caret in the first field", () => {
    const onDiscard = vi.fn()
    renderCard({ onDiscard })
    fireEvent.click(slot())
    const dialog = newCard()
    fireEvent.change(nameBox(), { target: { value: 'Travel card' } })
    fireEvent.change(limitBox(), { target: { value: '5000' } })

    press(discardButton()!)

    expect(onDiscard).toHaveBeenCalledTimes(1)
    expect(nameBox().value).toBe('')
    expect(limitBox().value).toBe('')
    // The same dialog, still open, its form still in the body.
    expect(newCard()).toBe(dialog)
    expect(dialog.contains(nameBox())).toBe(true)
    expect(nameBox().closest('form')!.hidden).toBe(false)
    expect(document.activeElement).toBe(nameBox())
    // Gone with the draft, and the slot no longer keeps one.
    expect(discardButton()).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close the new card form' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(slot().textContent).toBe('+ New card')
  })

  it("puts the caret where the dialog opens it: the form's focusOnOpen", () => {
    renderCard({ focusOnOpen: '#card-limit' })
    fireEvent.click(slot())
    fireEvent.change(nameBox(), { target: { value: 'Travel card' } })
    press(discardButton()!)
    expect(document.activeElement).toBe(limitBox())
  })

  it('moves the caret only once the reset has landed: the field takes it already emptied', () => {
    const seenAtFocus: string[] = []
    renderCard({ seenAtFocus })
    fireEvent.click(slot())
    fireEvent.change(nameBox(), { target: { value: 'Travel card' } })
    seenAtFocus.length = 0
    press(discardButton()!)
    expect(seenAtFocus).toEqual([''])
  })

  it("seats the caret again once the reset has landed, when the page's own reset moved it early", () => {
    const seenAtFocus: string[] = []
    renderCard({ seenAtFocus, resetFocuses: 'input[aria-label="Card name"]' })
    fireEvent.click(slot())
    fireEvent.change(nameBox(), { target: { value: 'Travel card' } })
    seenAtFocus.length = 0
    press(discardButton()!)
    // The page's reset took the caret to the name box while it still held the draft; the caret then
    // arrives again once the reset has landed, so the last focus finds the box empty.
    expect(seenAtFocus).toEqual(['Travel card', ''])
    expect(document.activeElement).toBe(nameBox())
  })

  it('so an AmountInput the reset focused early never restores the discarded figure on Escape', () => {
    renderCard({ focusOnOpen: '#card-limit', resetFocuses: '#card-limit' })
    fireEvent.click(slot())
    fireEvent.change(limitBox(), { target: { value: '5000' } })
    press(discardButton()!)
    expect(limitBox().value).toBe('')
    expect(document.activeElement).toBe(limitBox())
    // Escape restores what the box held when it took the caret: nothing, never the "5000" thrown away.
    fireEvent.keyDown(limitBox(), { key: 'Escape' })
    expect(limitBox().value).toBe('')
  })

  it('leaves a box that still held the caret empty: its blur never writes the discarded figure back', () => {
    renderCard()
    fireEvent.click(slot())
    limitBox().focus()
    fireEvent.change(limitBox(), { target: { value: '$5,000' } })
    // Pressed without moving the caret (a click that focuses nothing): the AmountInput still holds it, and
    // its blur writes "5000" into the form. Landing after the reset, that write would bring a figure back.
    fireEvent.click(discardButton()!)
    expect(limitBox().value).toBe('')
    expect(discardButton()).toBeNull()
    expect(document.activeElement).toBe(nameBox())
  })

  it('goes quiet while a save is in flight, as Close does, and a press then throws nothing away', () => {
    const onDiscard = vi.fn()
    const rerender = renderCard({ onDiscard })
    fireEvent.click(slot())
    fireEvent.change(nameBox(), { target: { value: 'Travel card' } })
    rerender({ onDiscard, status: 'saving' })
    const discard = discardButton()!
    expect(discard.getAttribute('aria-disabled')).toBe('true')
    // Quiet the house way, never natively disabled: a caret left on it stays.
    expect((discard as HTMLButtonElement).disabled).toBe(false)
    press(discard)
    expect(onDiscard).not.toHaveBeenCalled()
    expect(nameBox().value).toBe('Travel card')
    expect(document.activeElement).toBe(discard)
  })

  it('stays, quiet, while an add that emptied the form still saves: a caret left on it never falls to <body>', () => {
    const rerender = renderCard()
    fireEvent.click(slot())
    fireEvent.change(nameBox(), { target: { value: 'Travel card' } })
    rerender({ status: 'saving' })
    const discard = discardButton()!
    // Pressed (or Tabbed onto) while the add runs: the press is swallowed, the caret stays on it.
    press(discard)
    expect(document.activeElement).toBe(discard)

    // The add lands and empties the form while the reload still runs: no draft now, and still saving.
    fireEvent.click(screen.getByText('The add lands'))
    expect(nameBox().value).toBe('')
    expect(slot().textContent).toBe('+ New card')
    expect(discardButton()).toBe(discard)
    expect(discard.getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(discard)

    // The save done: its saving → saved closes the dialog, and the button goes with it, the caret on the slot.
    rerender({ status: 'saved' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(slot())
  })

  it('goes once that save is done in a dialog that stays open for the next entry (Vest exceptions)', () => {
    const rerender = renderCard({ stayOpenAfterAdd: true })
    fireEvent.click(slot())
    fireEvent.change(nameBox(), { target: { value: 'Travel card' } })
    rerender({ stayOpenAfterAdd: true, status: 'saving' })
    fireEvent.click(screen.getByText('The add lands'))
    expect(discardButton()).not.toBeNull()
    // Saved, the dialog stays for the next entry: no draft and nothing in flight, so nothing to discard.
    rerender({ stayOpenAfterAdd: true, status: 'saved' })
    expect(newCard()).toBeTruthy()
    expect(discardButton()).toBeNull()
  })
})
