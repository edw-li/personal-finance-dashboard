import type { ConfirmOptions } from '../feedback/confirm'

// "Discard your changes?" (2026-12-09 dialog polish spec §4.2, D34–D35). A reader's close of a dialog —
// its ×, Escape, a press on the dim, Back — asks first when the close would throw away input the reader
// typed. What a close would lose is the page's word (`unsaved` on its request, D34), never guessed from
// DOM events. The form's own Cancel and Close never ask: they are explicit, and Close keeps a draft. A
// page closing its dialog after a save, and every programmatic close, never ask either.

/** The question's words (D35). Keep editing is confirm's Cancel: the safe answer, under the caret. */
export const DISCARD_QUESTION = {
  title: 'Discard your changes?',
  confirmLabel: 'Discard',
  cancelLabel: 'Keep editing',
  tone: 'danger',
} as const satisfies Omit<ConfirmOptions, 'anchor'>

/** What the question reads off an entry a close would put away. */
export interface Closing {
  unsaved?: boolean
  busy?: boolean
}

/** A reader's close of `entries` asks first when one of them would lose typed input and is not busy. A
 *  busy dialog's close stays what it is today (spec §4.4): the question never stands in its own save's
 *  way. A busy dialog below an unsaved one does not keep that one from asking. */
export function asksFirst(entries: readonly Closing[]): boolean {
  return entries.some((entry) => entry.unsaved === true && entry.busy !== true)
}

type Ask = (options: ConfirmOptions) => Promise<boolean>

/** Where the caret last stood in the body of the dialog on top, and which dialog that was. */
export interface BodyCaret {
  dialog: string
  element: HTMLElement
}

/** The body of the dialog on screen: not its header (the ×, the ‹), not a leaving copy. */
const LIVE_BODY = '.dialog-layer:not(.is-leaving) .dialog-body'

/** Notes a caret that came to rest (a focusin's target) in the body of `dialog`, the one on top, as the
 *  caret Keep editing hands back. Anywhere else — the ×, the ‹, outside the layer — notes nothing. */
export function noteBodyCaret(memory: { current: BodyCaret | null }, target: EventTarget | null, dialog: string): void {
  if (target instanceof HTMLElement && target.closest(LIVE_BODY) !== null) memory.current = { dialog, element: target }
}

/**
 * The caret Keep editing hands back (D35): where it last stood in the body of `top`, the dialog on top —
 * the field being typed in — while that element is still there. By the time the question opens a press
 * on the × or the header's ‹ has moved the caret onto that button (a browser focuses a button on
 * mousedown), and a keyboard reader reaches either by Tab. Only when nothing in that body ever took the
 * caret, wherever it is now.
 */
export function caretToKeep(last: BodyCaret | null, top: string | undefined): Element | null {
  if (last !== null && last.dialog === top && last.element.isConnected && last.element.closest(LIVE_BODY) !== null) return last.element
  return document.activeElement
}

/**
 * The reader's close of `entries`, through the question. `proceed` is the close itself, exactly as it
 * runs without one; it runs at once when nothing typed would be lost. Otherwise confirm asks beside
 * `anchor` (the dialog's ×):
 * - **Discard:** `proceed`.
 * - **Keep editing** — its button, Escape, or a press outside the bubble: nothing closes, and the caret
 *   goes back to `caret` (the field being typed in — the provider passes caretToKeep's; by default where
 *   the caret is when the question opens), after confirm's own return to the anchor — when that element
 *   is still in the dialog layer.
 *
 * `question.current` is true while the question is open: a close asked then does nothing more (one
 * question at a time), and the provider reads it to tell a press that answers the question from a press
 * on the dim. `ask` is useConfirm()'s: outside a ConfirmProvider it throws, and so does this — a question
 * nobody can see must never quietly answer.
 */
export function closeAtReadersWord(
  question: { current: boolean },
  ask: Ask,
  anchor: HTMLElement | null,
  entries: readonly Closing[],
  proceed: () => void,
  caret: Element | null = document.activeElement,
): void {
  if (question.current) return
  // No anchor means no dialog on screen to ask from, and nothing there to lose.
  if (anchor === null || !asksFirst(entries)) {
    proceed()
    return
  }
  const answer = ask({ anchor, ...DISCARD_QUESTION })
  question.current = true
  void answer.then((discard) => {
    question.current = false
    if (discard) proceed()
    else if (caret instanceof HTMLElement && caret.isConnected && caret.closest('.dialog-layer') !== null) caret.focus({ preventScroll: true })
  })
}
