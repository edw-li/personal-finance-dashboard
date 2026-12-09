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

describe('insetFocusAfter (2026-12-08 manage tabs redesign spec §1.2)', () => {
  it('hands the slot the caret when the fallback is the submit of a closed inset', () => {
    const { formRef, slotRef, byId } = setup(true)
    expect(insetFocusAfter(() => byId('submit'), formRef, slotRef)()).toBe(byId('slot'))
  })

  it('keeps the submit of an open inset — the empty list a delete leaves shows it', () => {
    const { formRef, slotRef, byId } = setup(false)
    expect(insetFocusAfter(() => byId('submit'), formRef, slotRef)()).toBe(byId('submit'))
  })

  it('keeps a destination outside the form, and a null', () => {
    const { formRef, slotRef, byId } = setup(true)
    expect(insetFocusAfter(() => byId('neighbour'), formRef, slotRef)()).toBe(byId('neighbour'))
    expect(insetFocusAfter(() => null, formRef, slotRef)()).toBeNull()
  })
})
