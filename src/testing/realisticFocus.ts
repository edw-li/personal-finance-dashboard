import { fireEvent } from '@testing-library/react'

/**
 * Opt-in browser focus rules for jsdom (2026-12-09 dialog surfaces, lane F1 decision I7).
 *
 * jsdom's focus() moves the caret to any element of a focusable kind — one already detached, one
 * inside an `inert` subtree, one inside a `hidden` holder — where a browser leaves the caret where it
 * was. A test of focus RETURN (a dialog handing the caret back to a trigger behind an inert page, a
 * form parked in the dialog holder) then passes in jsdom for the wrong reason. Installed, focus() on
 * such an element does nothing, as in a browser.
 *
 * Install in beforeEach and call the returned restore in afterEach. Never in the global setup
 * (src/testing/setup.ts): suites that focus into hidden fixtures on purpose would break.
 */
export function installRealisticFocus(): () => void {
  const original = HTMLElement.prototype.focus
  HTMLElement.prototype.focus = function focus(this: HTMLElement, options?: FocusOptions) {
    if (!this.isConnected || this.closest('[inert], [hidden]') !== null) return
    original.call(this, options)
  }
  return () => {
    HTMLElement.prototype.focus = original
  }
}

/** What a press puts the caret on: the nearest element around its target that takes it. */
const TAKES_A_PRESS = 'button, input, select, textarea, a[href], [tabindex], [contenteditable="true"]'

/**
 * The first half of a pointer press as a browser runs it (2026-12-09 dialog polish): pointerdown, then
 * mousedown — with the default jsdom lacks. Unless the mousedown is cancelled, the caret moves to the
 * nearest element around the target that takes it (a button does, in Chromium: a press on a dialog's ×
 * leaves the field being typed in), or out to <body> when none does.
 */
export function pressDown(target: Element): void {
  fireEvent.pointerDown(target)
  if (!fireEvent.mouseDown(target)) return
  const taker = target.closest<HTMLElement>(TAKES_A_PRESS)
  if (taker !== null) taker.focus()
  else (document.activeElement as HTMLElement | null)?.blur()
}

/** The second half: pointerup, mouseup, and the click — a pointer's, so its detail is 1 (a keyboard's
 *  click has detail 0). */
export function pressUp(target: Element): void {
  fireEvent.pointerUp(target)
  fireEvent.mouseUp(target)
  fireEvent.click(target, { detail: 1 })
}

/** A whole press, both halves at once. Where what a browser lets land between them matters (a promise's
 *  answer), a test awaits between pressDown and pressUp instead. */
export function pressLikeABrowser(target: Element): void {
  pressDown(target)
  pressUp(target)
}
