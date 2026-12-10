/**
 * The success beat on a dialog's exit copy (2026-12-09 dialog polish spec §6.1, D37, D38).
 *
 * When a page closes its <Dialog> in the commit right after one where it was busy, its save has resolved and
 * the page let the dialog go. The dialog entry leaves at once — the page is live, the caret is returned — and
 * only what the reader sees lingers: the exit copy (snapshot.ts) holds still while its Save says it saved, then
 * fades as every exit does. The copy is the stage, never the live dialog.
 *
 * The copy is the dialog as its save began — the form as the reader submitted it (ExitCopy's componentDidUpdate,
 * review B), placed where the dialog now stands (placeLike) — or, where none was taken, the dialog as it closed,
 * copied before the commit that cleared the busy state (ExitCopy's getSnapshotBeforeUpdate). Either way the button
 * whose save ran has its spinner and aria-busy in it. That button is dressed in BusyButton's own success look (its
 * markup from feedback/successMark.ts), marked to crossfade from the busy face it had.
 */
import { SUCCESS_LABEL, successMarkElement } from '../feedback/successMark'

/** The phase of a ghost (the provider's exit copy): held still for the beat, or fading out. */
export type GhostPhase = 'beat' | 'fade'

/** The button whose save ran: the first busy BusyButton in the copy's body. Null when none is busy — a close
 *  that was no save, or a page whose Save is not a BusyButton — and the exit is the plain fade. */
export function findBeatButton(copy: HTMLElement): HTMLElement | null {
  return copy.querySelector<HTMLElement>('.dialog-body .busy-button[aria-busy="true"]')
}

/**
 * Dress the copy's busy button as saved: the success look (`is-success`) crossfading from its busy face
 * (`is-morphing`), the spinner and the check in the spinner's place, and the button's own word — its
 * `data-success-label` (snapshot.ts keeps it), else "Saved". aria-busy goes, so the busy rules let go of it.
 * Returns the button, or null when the copy has none to dress.
 */
export function stageSuccess(copy: HTMLElement): HTMLElement | null {
  const button = findBeatButton(copy)
  if (button === null) return null
  button.removeAttribute('aria-busy')
  button.classList.add('is-success', 'is-morphing')
  const children = Array.from(button.children)
  const spinner = children.find((child) => child.classList.contains('busy-spinner'))
  const mark = successMarkElement(button.ownerDocument)
  if (spinner === undefined) button.prepend(mark)
  else spinner.replaceWith(mark)
  const label = children.find((child) => child.classList.contains('busy-button-label'))
  if (label !== undefined) label.textContent = button.getAttribute('data-success-label') ?? SUCCESS_LABEL
  return button
}

/** A copy taken earlier stands where the live dialog stands NOW. Its place is a custom property script writes on
 *  the live section (2026-12-09 dialog polish spec §1.1, `--dialog-top`); a copy taken as a save began carries the
 *  place it had then, and the dialog may have moved since, as its content changed under the save. */
export function placeLike(copy: HTMLElement, live: HTMLElement): void {
  const top = live.style.getPropertyValue('--dialog-top')
  if (top === '') copy.style.removeProperty('--dialog-top')
  else copy.style.setProperty('--dialog-top', top)
}

/** The copy as its ghost shows it in `phase`: still for the beat — no exit, and no second entrance — then the
 *  exit's fade (dialog.css). Inert either way: the layer around a beat takes the presses, never the copy. */
export function showGhostPhase(node: HTMLElement, phase: GhostPhase): void {
  node.classList.toggle('is-beat', phase === 'beat')
  node.classList.toggle('is-leaving', phase === 'fade')
  node.setAttribute('inert', '')
}
