/**
 * Stacked dialogs slide sideways (2026-12-09 dialog polish spec §3.2). When a dialog opens over another (a push),
 * or the one below comes back (a pop), the outgoing dialog's still copy (snapshot.ts) is laid in the live layer
 * exactly where the outgoing dialog stood and slides 16px off to one side as it fades, while the new top enters
 * from the other side (dialog.css). The copy is taken before the commit that changes the top: in the provider's
 * open() for a push, in its settle() for a pop at the reader's word, and by the page's <Dialog> (ExitCopy) for a
 * pop its page makes.
 */

/** Where a dialog stood in its layer when it was copied: the copy is laid exactly there. */
export interface StackPlace {
  top: number
  left: number
  width: number
  height: number
}

/** Which way the stack moved: a push sends the outgoing dialog left, a pop sends it right. */
export type StackMove = 'push' | 'pop'

/** The dialog's box, relative to its layer — the positioned parent, fixed over the window — which the copy is laid
 *  in, absolutely. */
export function placeOf(section: HTMLElement): StackPlace {
  const box = section.getBoundingClientRect()
  const layer = section.parentElement?.getBoundingClientRect()
  return { top: box.top - (layer?.top ?? 0), left: box.left - (layer?.left ?? 0), width: box.width, height: box.height }
}

/** The copy as a stack copy: no exit and no beat of its own — its wrapper slides — and inert. */
export function asStackCopy(node: HTMLElement): void {
  node.classList.remove('is-leaving', 'is-beat')
  node.setAttribute('inert', '')
}
