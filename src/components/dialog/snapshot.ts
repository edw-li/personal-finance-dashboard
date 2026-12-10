/**
 * The dialog's exit copy (2026-12-09 dialog surfaces spec §2.1 "Motion"; lane F1 plan decision 6).
 *
 * The dock's ghost re-renders the closing request's content. A dialog cannot: its content is often
 * page-owned (<Dialog>), and the moment the entry closes that content parks in the hidden holder or
 * unmounts — a re-render would come out empty, or would pull the parked host back out of the holder.
 * So the provider takes a still copy of the dialog's DOM just before the commit that removes it, and
 * fades THAT out:
 *
 * - nothing in it answers a lookup: ids, names, label targets, id references and every data-* hook
 *   (`[data-edit]`, `[data-entry-id="7"]`, `[data-delete]`…) are stripped, so `getElementById`, a form's
 *   `elements`, an `aria-labelledby` and a page's row queries keep meaning the live page. Three data-*
 *   attributes stay: they only paint (a scroll box's edge fade, a segmented control's indicator, a
 *   Save's success word for the success beat);
 * - it looks like the dialog it replaces: typed values, choices and checks, canvas pixels (ECharts
 *   draws on canvas) and scroll offsets are carried over — `cloneNode` copies none of them reliably;
 * - it is no dialog: no role, no aria-modal, no tab stop, and `is-leaving` for dialog.css's exit;
 * - it glides nowhere: `cloneNode` copies a mid-glide section's `is-gliding` (geometry.ts, D30) but none of the
 *   glide's running animations, so a copy that kept it would stand at the glide's end size with its body's scrollbar
 *   hidden. The copy drops it; the live dialog keeps its own;
 * - it shows the content a page has just hidden: a page that closes its own form dialog sets the form's
 *   `hidden={!shown}` (review C7) in the commit that closes it, so the <Dialog> host's own children are
 *   drawn whatever their `hidden` says (review I-1). A `hidden` deeper in is the page's own and stays.
 */

const REFERENCES = [
  'id', 'name', 'for', 'form', 'autofocus',
  'aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns', 'aria-activedescendant',
] as const

/** The data-* attributes that only shape how the copy looks (tableScroll.css, shell.css), never a lookup — and a
 *  BusyButton's success word, which the copy says when the success beat plays on it (successBeat.ts). */
const PAINTS: ReadonlySet<string> = new Set(['data-scroll-more', 'data-indicator-ready', 'data-success-label'])

export interface DialogSnapshot {
  /** Unique per snapshot: the ghost layer is keyed on it, so a second ghost never shares the first's. */
  key: number
  /** The detached copy of the dialog, ready to append. */
  node: HTMLElement
  /** Puts the scroll offsets back; only an attached element can scroll, so call it after appending. */
  restoreScroll: () => void
}

let count = 0

function copyCanvas(from: HTMLCanvasElement, to: HTMLCanvasElement): void {
  // jsdom has no 2D context (asking for one only logs "not implemented"): the copy stays blank there.
  if (typeof CanvasRenderingContext2D === 'undefined') return
  try {
    to.getContext('2d')?.drawImage(from, 0, 0)
  } catch {
    // A zero-sized or tainted canvas: a blank copy is a fine 120ms fade.
  }
}

function copyField(from: Element, to: Element): void {
  if (from instanceof HTMLInputElement && to instanceof HTMLInputElement) {
    // A file input refuses any value but '' — and shows no value worth carrying anyway.
    if (from.type !== 'file') to.value = from.value
    to.checked = from.checked
  } else if (from instanceof HTMLTextAreaElement && to instanceof HTMLTextAreaElement) {
    to.value = from.value
  } else if (from instanceof HTMLSelectElement && to instanceof HTMLSelectElement) {
    Array.from(from.options).forEach((option, index) => {
      const copy = to.options[index]
      if (copy !== undefined) copy.selected = option.selected
    })
  } else if (from instanceof HTMLCanvasElement && to instanceof HTMLCanvasElement) {
    copyCanvas(from, to)
  }
}

export function snapshotDialog(source: HTMLElement): DialogSnapshot {
  const node = source.cloneNode(true) as HTMLElement
  // The same tree twice, so the two lists pair up element for element.
  const sources = [source, ...Array.from(source.querySelectorAll('*'))]
  const copies = [node, ...Array.from(node.querySelectorAll('*'))]
  const scrolled: Array<{ element: Element; top: number; left: number }> = []
  sources.forEach((from, index) => {
    const to = copies[index]
    if (to === undefined) return
    copyField(from, to)
    if (from.scrollTop !== 0 || from.scrollLeft !== 0) scrolled.push({ element: to, top: from.scrollTop, left: from.scrollLeft })
    for (const name of REFERENCES) to.removeAttribute(name)
    for (const { name } of Array.from(to.attributes)) {
      if (name.startsWith('data-') && !PAINTS.has(name)) to.removeAttribute(name)
    }
  })
  node.querySelectorAll('.dialog-host > [hidden]').forEach((element) => element.removeAttribute('hidden'))
  node.removeAttribute('role')
  node.removeAttribute('aria-modal')
  node.removeAttribute('tabindex')
  // Only the section itself ever carries it, and every dialog copy is taken of the section.
  node.classList.remove('is-gliding')
  node.classList.add('is-leaving')
  count += 1
  return {
    key: count,
    node,
    restoreScroll: () => {
      for (const { element, top, left } of scrolled) {
        element.scrollTop = top
        element.scrollLeft = left
      }
    },
  }
}
