import { describe, expect, it } from 'vitest'
import { snapshotDialog } from './snapshot'

/** A dialog as the provider renders one, its body holding a <Dialog>'s host. */
function dialogWith(body: string): HTMLElement {
  const section = document.createElement('section')
  section.className = 'dialog'
  section.innerHTML = `<header class="dialog-header"><h2 class="dialog-title">New card</h2></header>
    <div class="dialog-body"><div class="dialog-mount"><div class="dialog-host">${body}</div></div></div>`
  return section
}

describe('snapshotDialog', () => {
  // Review I-1: a page that closes its own form dialog hides the form (`hidden={!shown}`, C7) in the
  // commit that closes it; a copy taken late must still show it.
  it("draws a form its page has just hidden: `hidden` leaves the host's own children, nothing deeper", () => {
    const copy = snapshotDialog(dialogWith(
      '<form hidden aria-label="Card form"><input aria-label="Card name"><p class="form-error" hidden>Name is required</p></form>',
    )).node
    const form = copy.querySelector('form') as HTMLFormElement
    expect(form.hidden).toBe(false)
    // A part of the form its page keeps hidden stays hidden in the copy.
    expect((copy.querySelector('.form-error') as HTMLElement).hidden).toBe(true)
  })
})
