// The success beat's mark and word (2026-12-09 dialog polish spec §6.1, §6.2): one source for the check a
// BusyButton draws once its save has landed (`success`) and the one a dialog's exit copy draws on the Save whose
// save closed it (dialog/successBeat.ts), so the two are the same markup to the attribute.

/** The word a button says once its save has landed, unless it names its own (`successLabel`). */
export const SUCCESS_LABEL = 'Saved'

/** The check: one stroke on a 16-unit box. Its length is normalized to 1 (`pathLength`), so feedback.css draws
 *  it in with `stroke-dasharray: 1` and a dash offset from 1 to 0, whatever its real length. */
export const CHECK_VIEW_BOX = '0 0 16 16'
export const CHECK_PATH = 'M3.5 8.5 6.5 11.5 12.5 4.5'

const SVG_NS = 'http://www.w3.org/2000/svg'

/**
 * The mark as DOM — what BusyButton renders while `success`, attribute for attribute: the spinner and the check
 * stacked in the spinner's own cell, the spinner on its way out (feedback.css), the check drawing in.
 */
export function successMarkElement(document: Document): HTMLSpanElement {
  const mark = document.createElement('span')
  mark.className = 'busy-mark'
  mark.setAttribute('aria-hidden', 'true')
  const spinner = document.createElement('span')
  spinner.className = 'busy-spinner'
  spinner.setAttribute('aria-hidden', 'true')
  const check = document.createElementNS(SVG_NS, 'svg')
  check.setAttribute('class', 'busy-check')
  check.setAttribute('viewBox', CHECK_VIEW_BOX)
  check.setAttribute('aria-hidden', 'true')
  check.setAttribute('focusable', 'false')
  const path = document.createElementNS(SVG_NS, 'path')
  path.setAttribute('d', CHECK_PATH)
  path.setAttribute('pathLength', '1')
  check.appendChild(path)
  mark.append(spinner, check)
  return mark
}
