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

  // Review pass 2: pages find their rows and buttons by data-* hooks — `[data-edit]`, `[data-entry-id="7"]`,
  // `[data-delete]` — and the copy stays in the document for its fade.
  it('answers no data-attribute lookup, but keeps the two hooks that only paint', () => {
    const copy = snapshotDialog(dialogWith(
      '<form data-entry-scope><div data-entry-id="7"><button data-edit="7">Edit</button><button data-delete>Delete</button></div>'
      + '<div class="table-scroll" data-scroll-more="right"></div><div class="segmented-sliding" data-indicator-ready></div></form>',
    )).node
    expect(copy.querySelector('[data-entry-scope], [data-entry-id], [data-edit], [data-delete]')).toBeNull()
    // The scroll edge's fade and the sliding indicator: the copy looks like the dialog it replaces.
    expect(copy.querySelector('.table-scroll')?.getAttribute('data-scroll-more')).toBe('right')
    expect(copy.querySelector('.segmented-sliding')?.hasAttribute('data-indicator-ready')).toBe(true)
  })

  // A dialog closed within MOTION_MS.glide of a size change (D30): cloneNode keeps the section's `is-gliding`, which
  // hides the body's scrollbar, but none of the glide's running animations — the fading copy stood at its end size
  // with its scrollbar hidden. Exit, beat and stack copies are all taken here.
  it('takes no glide along: a copy of a section mid-glide has no is-gliding, and the live section keeps it', () => {
    const live = dialogWith('<form aria-label="Card form"><input aria-label="Card name"></form>')
    live.classList.add('is-gliding')
    const copy = snapshotDialog(live).node
    expect(copy.classList.contains('is-gliding')).toBe(false)
    expect(copy.classList.contains('dialog')).toBe(true)
    expect(live.classList.contains('is-gliding')).toBe(true)
  })

  // D21: what a <Dialog> renders keeps the page's line-height through its host's class; so must its copy.
  it("keeps the host's class, so the fading form keeps the page's line-height as the live one did (D21)", () => {
    const copy = snapshotDialog(dialogWith('<form aria-label="Card form"><input aria-label="Card name"></form>')).node
    expect(copy.querySelector('.dialog-body > .dialog-mount > .dialog-host > form')).not.toBeNull()
  })
})
