import { afterEach, describe, expect, it } from 'vitest'
import { insetFocusAfter } from './insetFocus'

afterEach(() => {
  document.body.innerHTML = ''
})

/** A list's neighbour Delete, the "+ New …" slot, and the inset form with its submit. */
function setup(closed: boolean) {
  document.body.innerHTML = `
    <button id="neighbour" type="button">Delete</button>
    <div class="form-add-row"><button id="slot" type="button">+ New thing</button></div>
    <form id="form"${closed ? ' hidden' : ''}><button id="submit" type="submit">Add thing</button></form>`
  const byId = (id: string) => document.getElementById(id) as HTMLElement
  return { formRef: { current: byId('form') }, slotRef: { current: byId('slot') }, byId }
}

describe('insetFocusAfter (2026-12-08 manage tabs redesign spec §1.2; 2026-12-09 dialog surfaces D10)', () => {
  it('hands the slot the caret when the fallback is the submit of a closed form', () => {
    const { formRef, slotRef, byId } = setup(true)
    expect(insetFocusAfter(() => byId('submit'), formRef, slotRef)()).toBe(byId('slot'))
  })

  // A form that shows is inside its open dialog (2026-12-09 dialog surfaces spec §10.1, C7): the page
  // under it is inert, slot included, so the dialog's submit is the one place the caret can go — after
  // a refused Undo pressed on a toast over the dialog, or a reload that lands with the caret lost.
  it('keeps the submit of a form that shows — inside its open dialog, the one place the caret can go', () => {
    const { formRef, slotRef, byId } = setup(false)
    expect(insetFocusAfter(() => byId('submit'), formRef, slotRef)()).toBe(byId('submit'))
  })

  it('keeps a destination outside the form, and a null', () => {
    const { formRef, slotRef, byId } = setup(true)
    expect(insetFocusAfter(() => byId('neighbour'), formRef, slotRef)()).toBe(byId('neighbour'))
    expect(insetFocusAfter(() => null, formRef, slotRef)()).toBeNull()
  })
})
