import { useEffect } from 'react'
import type { RefObject } from 'react'
import { MOTION_MS } from '../../theme/motion'
import { ensureVisible, scrollParentOf, stickyHeaderOf, unitExtent } from '../reorder/reorderDom'
import { useLatest } from '../reorder/useLatest'
import { revealInBox } from '../tableScrollDom'
import { prefersReducedMotion } from '../useReducedMotion'
import { focusEditorField } from './focusable'
import './feedback.css'

// Edits come to the user (2026-09-25 polish spec §5.1, D5; contract C3): the helpers that put the
// thing a save, a create, a delete or an Undo touched where the user is looking, and let Escape leave
// an editor.

/** An editor's fields — never a hidden input or a disabled one. A form dialog's default first field. */
export const FIELDS = 'input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea:not(:disabled)'

/** The band a form that states no scroll margin of its own borrows for its reveal: clear of the sticky
 *  scope row (PageFrame measures it into --sticky-inset), as LocalSections and the Settings cards
 *  already keep theirs. */
const FALLBACK_MARGIN_TOP = 'calc(var(--sticky-inset, 0px) + 0.75rem)'
const FALLBACK_MARGIN_BOTTOM = '0.75rem'

/** A row revealed inside its own scroll box stands this far clear of the box's edge (tableScroll.css's
 *  4px row margins). */
const ROW_MARGIN_PX = 4

const unset = (margin: string | undefined) => margin === undefined || margin === '' || margin === '0px'

/** The room a field revealed in a dialog body keeps from the body's top and from its sticky foot. */
const DIALOG_MARGIN_PX = 12

/** A dialog body's sticky foot (dialog.css: `.dialog-body :is(.form-inset-foot, .dialog-foot)`). */
const DIALOG_FOOT = '.form-inset-foot, .dialog-foot'

/** Show `target` inside its dialog's body by the least travel, clear of the body's top edge and of the
 *  sticky foot that covers the body's bottom (revealInBox's arithmetic). Only the body moves: the page
 *  under the scrim stays where the reader left it. A target taller than the band shows its top. */
function revealInDialogBody(body: HTMLElement, target: HTMLElement): void {
  const view = body.getBoundingClientRect()
  const foot = target.closest(DIALOG_FOOT) === null ? body.querySelector<HTMLElement>(DIALOG_FOOT) : null
  const footHeight = foot?.getBoundingClientRect().height ?? 0
  // clientTop + clientHeight, not the rect's bottom: a sideways scrollbar sits inside the rect.
  const top = view.top + body.clientTop + DIALOG_MARGIN_PX
  const bottom = view.top + body.clientTop + body.clientHeight - footHeight - DIALOG_MARGIN_PX
  const box = target.getBoundingClientRect()
  if (box.top < top) body.scrollTop -= top - box.top
  else if (box.bottom > bottom) body.scrollTop += Math.min(box.bottom - bottom, box.top - top)
}

/**
 * Bring an editor to the user: focus its first field or `focusSelector` match with `preventScroll`,
 * select its text, then scroll `form` by the least travel (`block: 'nearest'`; smooth, or instant
 * under reduced motion). A form that
 * states no scroll margin borrows the sticky-row band for the one call, so its top never lands under
 * the scope row.
 *
 * Inside a dialog (2026-12-09 dialog surfaces spec §3.3) the dialog body is the one scroller: the
 * field — with its label, when one wraps it — is shown there, clear of the sticky foot, and nothing
 * else moves. Never scrollIntoView there: it would scroll every scrolling ancestor, the page under
 * the scrim included.
 */
export function revealEditor(form: HTMLElement | null, focusSelector?: string): void {
  if (form === null) return
  const field = form.querySelector<HTMLElement>(focusSelector ?? FIELDS)
  if (field !== null) {
    // Edge's native date focus can cancel an already requested smooth scroll, even with
    // preventScroll. Request the reveal last so the field clears the sticky scope row.
    focusEditorField(field, { preventScroll: true })
  }
  const body = form.closest<HTMLElement>('.dialog-body')
  if (body !== null) {
    revealInDialogBody(body, field === null ? form : field.closest<HTMLElement>('label') ?? field)
    return
  }
  const computed = getComputedStyle(form)
  const own = { top: form.style.scrollMarginTop, bottom: form.style.scrollMarginBottom }
  if (unset(computed.scrollMarginTop)) form.style.scrollMarginTop = FALLBACK_MARGIN_TOP
  if (unset(computed.scrollMarginBottom)) form.style.scrollMarginBottom = FALLBACK_MARGIN_BOTTOM
  // Optional call, the house idiom: jsdom has no scrollIntoView. The target is fixed at the call, so
  // the borrowed margin can go straight back.
  form.scrollIntoView?.({ block: 'nearest', behavior: prefersReducedMotion() ? 'instant' : 'smooth' })
  form.style.scrollMarginTop = own.top
  form.style.scrollMarginBottom = own.bottom
}

/**
 * End an edit by blurring the field that holds the caret inside `root` (review decision I6, D16). An
 * AmountInput commits its typed figure on blur, and a handler that ended an edit by focusing the page
 * (a row's Edit, a trigger) relied on that blur to commit into the old form before its reset. Under a
 * dialog the page is inert and that focus() does nothing, so such a handler calls this first: the
 * blur, and the commit with it, happen at once. A caret anywhere else is left alone.
 */
export function blurActiveInside(root: Element | RefObject<Element | null> | null): void {
  const element = root === null || root instanceof Element ? root : root.current
  const active = document.activeElement
  if (element === null || !(active instanceof HTMLElement) || !element.contains(active)) return
  active.blur()
}

/**
 * Show `row` within its own list, scrolling only what has to move: a capped TableScroll box scrolls
 * itself (revealInBox — clear of its pinned header and footer); the older caps (`.settings-scroll`,
 * `.categories-scroll`) and any other scrolling ancestor scroll just clear of their edge and sticky
 * header (ensureVisible); only a row with no scrolling ancestor moves the page. So a repeat-entry
 * form above a capped list keeps its caret on screen (spec §5.3).
 */
export function revealRow(row: HTMLElement | null): void {
  if (row === null || !row.isConnected) return
  const scroller = scrollParentOf(row)
  if (scroller === null) {
    row.scrollIntoView?.({ block: 'nearest' })
    return
  }
  if (scroller.classList.contains('table-scroll')) {
    revealInBox(scroller, row)
    return
  }
  const { top, height } = unitExtent([row], scroller)
  ensureVisible(scroller, top, height, stickyHeaderOf(row, scroller), ROW_MARGIN_PX)
}

/** The live flash timers, and the live refusal rings': a second mark of one element restarts it. */
const flashes = new WeakMap<HTMLElement, number>()
const refusals = new WeakMap<HTMLElement, number>()

/** Mark `el` with the boolean `attribute` for MOTION_MS.flash — feedback.css's animation for it runs on --t-flash,
 *  the same number, so the attribute leaves as it ends. A second mark while one runs restarts it. */
function markForFlash(el: HTMLElement, attribute: string, timers: WeakMap<HTMLElement, number>): void {
  const running = timers.get(el)
  if (running !== undefined) {
    window.clearTimeout(running)
    el.removeAttribute(attribute)
    // A style flush between the two writes, or the browser would see no change and not restart it.
    el.getBoundingClientRect()
  }
  el.setAttribute(attribute, '')
  timers.set(
    el,
    window.setTimeout(() => {
      el.removeAttribute(attribute)
      timers.delete(el)
    }, MOTION_MS.flash),
  )
}

/** The one "this changed" cue (spec §5.1): `data-flash` for MOTION_MS.flash — feedback.css's wash
 *  runs on --t-flash, the same number, so the attribute leaves as the wash ends. */
export function flashElement(el: HTMLElement | null): void {
  if (el === null) return
  markForFlash(el, 'data-flash', flashes)
}

/**
 * A refusal about one field (2026-12-09 dialog polish spec §6.3): everything revealEditor does — the caret in the
 * field at fault, its text selected, the field shown — and the field marked `data-refused` for MOTION_MS.flash, so
 * feedback.css swells one ring in --negative around it, once. Under reduced motion there is no ring; the caret
 * still lands. For a refusal only: an editor's opening focus stays revealEditor's, and a refusal that names no
 * field moves nothing, as before.
 */
export function refuseField(form: HTMLElement | null, focusSelector?: string): void {
  revealEditor(form, focusSelector)
  const field = form?.querySelector<HTMLElement>(focusSelector ?? FIELDS) ?? null
  if (field !== null) markForFlash(field, 'data-refused', refusals)
}

/**
 * Escape inside `ref` leaves the editor (spec D5): `onCancel` runs and the key is claimed, so the
 * detail panel's own Escape (a document listener that yields to a claimed key) stays shut. An Escape
 * an inner popover already claimed — usePopoverDismiss listens in the capture phase, ahead of this —
 * or one that ends an IME composition is left alone. Keyed on `enabled`: pass the editing flag, so the
 * listener binds when the editor mounts.
 */
export function useEscapeCancel(
  ref: RefObject<HTMLElement | null>,
  onCancel: () => void,
  enabled = true,
): void {
  const cancel = useLatest(onCancel)
  useEffect(() => {
    const el = ref.current
    if (!enabled || el === null) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      cancel.current()
    }
    el.addEventListener('keydown', onKeyDown)
    return () => el.removeEventListener('keydown', onKeyDown)
  }, [ref, enabled, cancel])
}
