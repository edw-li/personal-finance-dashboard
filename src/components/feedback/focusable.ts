/** What can take the caret: THE list the feedback blocks walk — the confirm popover's Tab loop (a link
 *  in a question's body included) and useDeleteWithUndo's hand-off to a row's controls. It is
 *  DetailPanelProvider's selector widened to summaries and any tabindex of 0 or more. Disabled controls
 *  and tabindex="-1" are out; an aria-disabled button is IN — a quiet button keeps its focus by design
 *  (BusyButton). */
export const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), ' +
  'textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])'

/** Everything under `root` that can take the caret, in document order, minus whatever sits inside a
 *  `hidden` subtree. */
export function focusablesIn(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.closest('[hidden]') === null)
}

/** Inside a closed <details>, only its own summary shows. */
function insideClosedDetails(el: HTMLElement): boolean {
  for (let node = el.parentElement; node !== null; node = node.parentElement) {
    if (node instanceof HTMLDetailsElement && !node.open && !(el.tagName === 'SUMMARY' && el.parentElement === node)) return true
  }
  return false
}

const isGroupedRadio = (el: HTMLElement): el is HTMLInputElement =>
  el instanceof HTMLInputElement && el.type === 'radio' && el.name !== ''

/** What Tab actually stops on, in document order (2026-12-09 dialog surfaces, lane F1 M8): the
 *  focusable list minus what a browser's Tab passes over — anything inert, anything inside a closed
 *  <details> but its summary, and every radio of a named group but ONE: the checked one, or the
 *  group's first while none is checked (arrows move within a group, Tab moves between groups). The
 *  dialog's Tab loop walks it. */
export function tabbablesIn(root: ParentNode): HTMLElement[] {
  const nodes = focusablesIn(root).filter((el) => el.closest('[inert]') === null && !insideClosedDetails(el))
  // A group is its name within its form: the same name in two forms is two groups.
  const stops = new Map<HTMLFormElement | null, Map<string, HTMLInputElement>>()
  for (const el of nodes) {
    if (!isGroupedRadio(el)) continue
    const groups = stops.get(el.form) ?? new Map<string, HTMLInputElement>()
    stops.set(el.form, groups)
    const stop = groups.get(el.name)
    if (stop === undefined || (!stop.checked && el.checked)) groups.set(el.name, el)
  }
  return nodes.filter((el) => !isGroupedRadio(el) || stops.get(el.form)?.get(el.name) === el)
}

/** The caret fell out of the page: onto <body>, or out with the element that held it. */
export function caretLost(): boolean {
  const active = document.activeElement
  return active === null || active === document.body || !active.isConnected
}

/** Give an editor's field the caret as the editor opens (spec D5): focus it, and select a text field's
 *  whole text, so the first keystroke replaces what it holds — a kept draft, the name an Edit loaded.
 *  revealEditor's rule; a dialog's opening focus (initialFocus) follows it too, so a form opens alike
 *  inline and in a dialog (review round 2, B). select() does nothing where there is no text to select. */
export function focusEditorField(field: HTMLElement, options?: FocusOptions): void {
  field.focus(options)
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.select()
}
