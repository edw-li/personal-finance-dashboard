import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmProvider, useConfirm } from '../feedback/confirm'
import type { ConfirmOptions } from '../feedback/confirm'
import { asksFirst, caretToKeep, closeAtReadersWord, DISCARD_QUESTION, noteBodyCaret } from './discard'
import type { BodyCaret } from './discard'

afterEach(cleanup)

/** Lets a settled answer's continuation run: the question answers through a promise. */
const settle = () => act(async () => {})

describe('asksFirst — who asks before closing (2026-12-09 dialog polish spec D34, D35)', () => {
  it('asks when an entry would lose typed input and is not busy itself', () => {
    expect(asksFirst([{ unsaved: true }])).toBe(true)
    expect(asksFirst([{}, { unsaved: true }])).toBe(true)
    // A save in flight in another entry (one below) does not keep an unsaved one from asking.
    expect(asksFirst([{ busy: true }, { unsaved: true }])).toBe(true)
  })

  it('never for entries that lose nothing, nor for one whose own save is in flight (spec §4.4)', () => {
    expect(asksFirst([])).toBe(false)
    expect(asksFirst([{}, { unsaved: false }])).toBe(false)
    expect(asksFirst([{ unsaved: true, busy: true }])).toBe(false)
    expect(asksFirst([{ busy: true }, { unsaved: true, busy: true }])).toBe(false)
  })
})

describe('closeAtReadersWord — the question (D35), with a stand-in confirm', () => {
  /** A confirm whose answer the test gives: settle(true) is Discard, settle(false) Keep editing. */
  function standIn() {
    const asked: ConfirmOptions[] = []
    let answer: (yes: boolean) => void = () => {}
    const ask = vi.fn((options: ConfirmOptions) => {
      asked.push(options)
      return new Promise<boolean>((resolve) => { answer = resolve })
    })
    return { ask, asked, answer: (yes: boolean) => answer(yes) }
  }
  /** The live dialog layer in miniature: a field being typed in, and the × the question stands beside. */
  function layer() {
    const root = document.createElement('div')
    root.className = 'dialog-layer'
    root.innerHTML = '<input aria-label="Card name" /><button type="button" aria-label="Close">×</button>'
    document.body.appendChild(root)
    const field = root.querySelector('input') as HTMLInputElement
    const close = root.querySelector('button') as HTMLButtonElement
    return { root, field, close }
  }
  afterEach(() => { document.body.innerHTML = '' })

  it('closes at once, asking nothing, when nothing typed would be lost', () => {
    const { ask } = standIn()
    const proceed = vi.fn()
    const question = { current: false }
    closeAtReadersWord(question, ask, layer().close, [{ unsaved: false }], proceed)
    expect(proceed).toHaveBeenCalledTimes(1)
    expect(ask).not.toHaveBeenCalled()
    expect(question.current).toBe(false)
  })

  it('asks beside the ×, in its own words; Discard runs the close itself', async () => {
    const { ask, asked, answer } = standIn()
    const proceed = vi.fn()
    const question = { current: false }
    const { close } = layer()
    closeAtReadersWord(question, ask, close, [{ unsaved: true }], proceed)
    expect(asked).toEqual([{ anchor: close, ...DISCARD_QUESTION }])
    expect(DISCARD_QUESTION).toEqual({ title: 'Discard your changes?', confirmLabel: 'Discard', cancelLabel: 'Keep editing', tone: 'danger' })
    expect(question.current).toBe(true)
    expect(proceed).not.toHaveBeenCalled()
    answer(true)
    await settle()
    expect(proceed).toHaveBeenCalledTimes(1)
    expect(question.current).toBe(false)
  })

  it('Keep editing closes nothing and puts the caret back in the field it was in', async () => {
    const { ask, answer } = standIn()
    const proceed = vi.fn()
    const question = { current: false }
    const { field, close } = layer()
    field.focus()
    closeAtReadersWord(question, ask, close, [{ unsaved: true }], proceed)
    // Confirm hands the caret to its anchor before it answers.
    close.focus()
    answer(false)
    await settle()
    expect(proceed).not.toHaveBeenCalled()
    expect(question.current).toBe(false)
    expect(document.activeElement).toBe(field)
  })

  it('asks one question at a time: a close asked while it is open does nothing more', async () => {
    const { ask, answer } = standIn()
    const proceed = vi.fn()
    const question = { current: false }
    const { close } = layer()
    closeAtReadersWord(question, ask, close, [{ unsaved: true }], proceed)
    closeAtReadersWord(question, ask, close, [{ unsaved: true }], proceed)
    // Not even a close that would lose nothing slips past an open question.
    closeAtReadersWord(question, ask, close, [{}], proceed)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(proceed).not.toHaveBeenCalled()
    answer(true)
    await settle()
    expect(proceed).toHaveBeenCalledTimes(1)
  })

  it('leaves the caret where it is when the element it was in has left the dialog layer', async () => {
    const { ask, answer } = standIn()
    const question = { current: false }
    const { field, close } = layer()
    field.focus()
    closeAtReadersWord(question, ask, close, [{ unsaved: true }], vi.fn())
    close.focus()
    field.remove()
    answer(false)
    await settle()
    expect(document.activeElement).toBe(close)
  })

  it('hands the caret back to the one it is given — the body\'s last — over the × that holds it now', async () => {
    const { ask, answer } = standIn()
    const { field, close } = layer()
    // A browser's press on the × has put the caret there before the question opens.
    close.focus()
    closeAtReadersWord({ current: false }, ask, close, [{ unsaved: true }], vi.fn(), field)
    answer(false)
    await settle()
    expect(document.activeElement).toBe(field)
  })

  it('never asks for an entry whose own save is in flight: the close runs as it does today', () => {
    const { ask } = standIn()
    const proceed = vi.fn()
    closeAtReadersWord({ current: false }, ask, layer().close, [{}, { unsaved: true, busy: true }], proceed)
    expect(ask).not.toHaveBeenCalled()
    expect(proceed).toHaveBeenCalledTimes(1)
  })

  it('throws when it cannot ask (no ConfirmProvider), and leaves no question open', () => {
    const question = { current: false }
    const unprovided = () => { throw new Error('useConfirm() asked outside a <ConfirmProvider>') }
    expect(() => closeAtReadersWord(question, unprovided, layer().close, [{ unsaved: true }], vi.fn())).toThrow('ConfirmProvider')
    expect(question.current).toBe(false)
  })
})

describe('the caret Keep editing hands back — noteBodyCaret, caretToKeep (D35)', () => {
  /** The live dialog layer as the provider draws it: the × in the header, the field in the body. */
  function layer(className = 'dialog-layer') {
    const root = document.createElement('div')
    root.className = className
    root.innerHTML =
      '<section class="dialog"><header class="dialog-header"><button type="button" aria-label="Close">×</button></header>' +
      '<div class="dialog-body"><input aria-label="Card name" /></div></section>'
    document.body.appendChild(root)
    return { field: root.querySelector('input') as HTMLInputElement, close: root.querySelector('button') as HTMLButtonElement }
  }
  afterEach(() => { document.body.innerHTML = '' })

  it('notes a caret that comes to rest in the body — never one on the ×, nor in a leaving copy', () => {
    const { field, close } = layer()
    const memory: { current: BodyCaret | null } = { current: null }
    noteBodyCaret(memory, close, 'form')
    expect(memory.current).toBeNull()
    noteBodyCaret(memory, field, 'form')
    expect(memory.current).toEqual({ dialog: 'form', element: field })
    noteBodyCaret(memory, close, 'form')
    noteBodyCaret(memory, document.body, 'form')
    noteBodyCaret(memory, layer('dialog-layer is-leaving').field, 'form')
    expect(memory.current).toEqual({ dialog: 'form', element: field })
  })

  it('hands back the body\'s last caret though the × holds it now; else the caret where it stands', () => {
    const { field, close } = layer()
    close.focus()
    expect(caretToKeep({ dialog: 'form', element: field }, 'form')).toBe(field)
    // Nothing in the body ever took it.
    expect(caretToKeep(null, 'form')).toBe(close)
    // A caret noted in another dialog — the one below, before this one opened — is no caret of this one.
    expect(caretToKeep({ dialog: 'receipt', element: field }, 'form')).toBe(close)
    // Nor one that has left the dialog.
    field.remove()
    expect(caretToKeep({ dialog: 'form', element: field }, 'form')).toBe(close)
  })
})

describe('closeAtReadersWord — the question through the app’s confirm bubble', () => {
  let ask: ReturnType<typeof useConfirm> = () => Promise.resolve(false)
  function Layer() {
    ask = useConfirm()
    return createElement('div', null,
      createElement('p', null, 'The page'),
      createElement('div', { className: 'dialog-layer' },
        createElement('input', { 'aria-label': 'Card name' }),
        createElement('button', { type: 'button', 'aria-label': 'Close' }, '×')))
  }
  function renderLayer() {
    render(createElement(ConfirmProvider, null, createElement(Layer)))
    const field = screen.getByRole('textbox', { name: 'Card name' })
    const close = screen.getByRole('button', { name: 'Close' })
    return { field, close }
  }
  const question = () => screen.queryByRole('alertdialog', { name: 'Discard your changes?' })

  it('puts the caret on Keep editing; Discard answers yes and the close runs', async () => {
    const { field, close } = renderLayer()
    field.focus()
    const proceed = vi.fn()
    const open = { current: false }
    act(() => closeAtReadersWord(open, ask, close, [{ unsaved: true }], proceed))
    expect(question()).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep editing' }))
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await settle()
    expect(proceed).toHaveBeenCalledTimes(1)
    expect(question()).toBeNull()
  })

  it('Escape answers Keep editing: nothing closes, and the caret is back in the field', async () => {
    const { field, close } = renderLayer()
    field.focus()
    const proceed = vi.fn()
    const open = { current: false }
    act(() => closeAtReadersWord(open, ask, close, [{ unsaved: true }], proceed))
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' })
    await settle()
    expect(question()).toBeNull()
    expect(proceed).not.toHaveBeenCalled()
    expect(open.current).toBe(false)
    expect(document.activeElement).toBe(field)
  })

  it('a press outside the bubble answers Keep editing too', async () => {
    const { field, close } = renderLayer()
    field.focus()
    const proceed = vi.fn()
    const open = { current: false }
    act(() => closeAtReadersWord(open, ask, close, [{ unsaved: true }], proceed))
    fireEvent.pointerDown(screen.getByText('The page'))
    await settle()
    expect(question()).toBeNull()
    expect(proceed).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(field)
  })
})
