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
