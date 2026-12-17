import { Children, Fragment, cloneElement, isValidElement, useEffect, useId, useRef } from 'react'
import type { KeyboardEvent, ReactElement, ReactNode } from 'react'
import { Ellipsis } from 'lucide-react'
import BusyButton from './feedback/BusyButton'
import { placeRowMenu } from './rowMenuPlacement'
import './rowActions.css'

/**
 * Quiet rows (2026-12-16 secondary tabs UX spec §3): one row-action grammar for every editable table.
 *
 * At rest a row shows one quiet kebab. Its primary action ("Edit") appears beside the kebab on row hover
 * or keyboard focus inside the row — its space always reserved, so nothing moves; always shown under
 * `(hover: none)`. The kebab opens a native popover menu with the row's other actions, a separator, then
 * the destructive one in --negative ink, last.
 *
 * ## API (what a table passes)
 *
 * ```tsx
 * <td className="row-actions">
 *   <RowActions
 *     name={row.name}                 // "More actions for {name}": the kebab's and the menu's names
 *     locked={rowLocked}              // the table's own busy / lifted / pending rule: the menu cannot open
 *     busy={rowBusy.has(row.id)}      // one of THIS row's menu actions is in flight: the kebab spins
 *     primary={<BusyButton type="button" className="button" data-edit aria-label={`Edit ${row.name}`}
 *       aria-haspopup="dialog" inert={rowLocked} onClick={…}>Edit</BusyButton>}
 *     danger={<BusyButton type="button" className="button" data-delete aria-label={`Delete ${row.name}`}
 *       inert={rowLocked} onClick={…}>Delete</BusyButton>}
 *   >
 *     <BusyButton type="button" className="button" aria-label={`Retire ${row.name}`} inert={rowLocked}
 *       onClick={…}>Retire</BusyButton>
 *     {offered && <Link className="button" to={…}>Model sale →</Link>}
 *   </RowActions>
 * </td>
 * ```
 *
 * - `primary`, the children and `danger` are the CALLER's own elements — `BusyButton .button`, or a
 *   `Link` with `.button` for a navigation item — with their accessible names, handlers, `data-*` hooks,
 *   `aria-haspopup`, busy and inert states. The component only arranges them and adds its classes
 *   (`row-action-primary`, `row-action-item`, `row-action-danger`) to their `className`. Pass each item
 *   as a direct element (no fragments: one is unwrapped, its children taken as items, with a warning in
 *   development); `false` / `null` children and a `false` / `null` danger (not offered) are skipped.
 * - Children are the menu's ordinary items, in the order given; `danger` is optional and always last,
 *   after a separator (drawn only when both are there). With neither, no kebab and no menu are drawn.
 * - The kebab carries `data-row-more`: a caller's caret hand-back (a delete's `focusAfter`, an Undo's
 *   landing) targets it, never a button inside the closed menu, which a browser cannot focus.
 *
 * ## Behaviour
 *
 * - Structure: `div.row-actions-group` > primary, the kebab (`button.row-action-more`, a BusyButton with
 *   `popoverTarget`), and `div[popover="auto"].row-action-menu` (`role="group"`, named like the kebab).
 *   No `role="menu"`: the items stay buttons, with the names and roles tests and assistive tech use.
 * - The native popover gives light dismiss, Escape and focus return. The component adds: a click
 *   anywhere in the menu closes it, and the caret moves to the kebab BEFORE the item's own handler runs
 *   — so an action chosen from the menu leaves the caret on the kebab, and useDeleteWithUndo, which
 *   records the index of the focused control among the row's, lands a delete's neighbour and an Undo's
 *   restored row on their kebabs. ArrowUp / ArrowDown / Home / End move between items; ArrowDown /
 *   ArrowUp on the kebab open the menu on its first / last item. Without the Popover API these keys do
 *   nothing: the inline items behave as rows did before.
 * - Locked: the kebab is QUIET (aria-disabled, BusyButton's grammar), never natively disabled — a
 *   disabled button cannot hold the caret a delete hands it. The quiet press is swallowed, which also
 *   cancels the native popovertarget toggle, and a menu open when its row locks or goes busy is closed.
 * - Without CSS anchor positioning the open menu is placed `position: fixed` under the kebab by
 *   `placeRowMenu`, and follows it on scroll and resize. It is hidden (`visibility: hidden`) from
 *   `beforetoggle` until it has been placed, so it never paints a frame at the popover's default place.
 *   Without the Popover API (`@supports not
 *   selector(:popover-open)` in rowActions.css) the items render inline after the primary, as rows did
 *   before, and the kebab is hidden.
 *
 * The table cell stays a real table cell: put the component in `td.row-actions` and never give that td
 * `display: flex` (rowActions.css sizes it). The row takes the hover wash while hovered, focused within
 * or while its menu is open.
 */
export interface RowActionsProps {
  /** The row's name, as its buttons say it: "More actions for {name}". */
  name: string
  /** The row's primary action, shown on hover / focus within. Left out where every action of the row is
   *  in its menu: the group is then the kebab alone. */
  primary?: ReactElement
  /** The menu's ordinary items, in order. */
  children?: ReactNode
  /** The destructive action, last in the menu after a separator, in --negative ink. `null` / `false`:
   *  none (a conditional `danger={cond ? <X /> : null}`). */
  danger?: ReactElement | null | false
  /** The table's own lock for this row (busy / lifted / pending): the kebab is quiet and opens nothing. */
  locked?: boolean
  /** One of this row's menu actions is in flight: the kebab shows the busy spinner. */
  busy?: boolean
}

type PopoverElement = HTMLDivElement & { showPopover?: () => void; hidePopover?: () => void }

/** Anchor positioning is there: the stylesheet places the menu. jsdom has no `CSS`. */
function anchorsSupported(): boolean {
  return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('position-area', 'bottom span-left')
}

/** The caller's element with `extra` added to its className. A Fragment takes no className: it is
 *  unwrapped, its own elements classed, with a warning in development (the documented rule is "no
 *  fragments"). */
function withClass(node: ReactNode, extra: string): ReactNode {
  if (!isValidElement<{ className?: string; children?: ReactNode }>(node)) return node
  if (node.type === Fragment) {
    if (import.meta.env.DEV) {
      console.error('RowActions: pass each action as a direct element, not inside a Fragment — its items were unwrapped.')
    }
    return Children.map(node.props.children, (child) => withClass(child, extra))
  }
  const own = node.props.className
  return cloneElement(node, { className: own ? `${own} ${extra}` : extra })
}

/** The Popover API is there: without it the menu's items are inline (rowActions.css) and the arrow keys
 *  are the page's, as they were before the menu. */
const popoverSupported = (menu: PopoverElement | null): menu is PopoverElement & { showPopover: () => void } =>
  menu !== null && typeof menu.showPopover === 'function'

/** The menu's items that can take the caret, in order. */
function itemsOf(menu: HTMLElement | null): HTMLElement[] {
  if (menu === null) return []
  return Array.from(menu.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]'))
}

export default function RowActions({ name, primary, children, danger, locked = false, busy = false }: RowActionsProps) {
  const menuId = useId()
  const moreRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<PopoverElement>(null)
  /** Places the open menu now (the fallback path only), for a keyboard open that focuses into it at once. */
  const placeNow = useRef<(() => void) | null>(null)
  const items = Children.toArray(children).filter(isValidElement)
  const dangerItem = isValidElement(danger) ? danger : null
  const hasMenu = items.length > 0 || dangerItem !== null

  // A menu open when its row locks (a request started, a row lifted) or goes busy closes: nothing in it
  // may run now.
  useEffect(() => {
    if (!locked && !busy) return
    try {
      menuRef.current?.hidePopover?.()
    } catch {
      // Not showing, or no Popover API: nothing to close.
    }
  }, [locked, busy])

  // The fallback placement (spec §3.2): only where the stylesheet cannot anchor the menu to the kebab.
  useEffect(() => {
    const menu = menuRef.current
    if (menu === null || anchorsSupported()) return
    // Placed, then shown: `beforetoggle` (synchronous, before the popover shows) hides it, and the place
    // clears that once the menu stands under the kebab. `toggle` is a queued task — on its own the browser
    // could paint the open menu one frame at the popover's default place or the last row's.
    const place = () => {
      const more = moreRef.current
      if (more === null) return
      menu.style.inset = 'auto'
      menu.style.margin = '0'
      const box = menu.getBoundingClientRect()
      const { top, left } = placeRowMenu(more.getBoundingClientRect(), box, {
        width: document.documentElement.clientWidth,
        height: document.documentElement.clientHeight,
      })
      menu.style.top = `${top}px`
      menu.style.left = `${left}px`
      menu.style.visibility = ''
    }
    const stop = () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
    const stateOf = (event: Event) => (event as Event & { newState?: string }).newState
    const onBeforeToggle = (event: Event) => {
      if (stateOf(event) === 'open') menu.style.visibility = 'hidden'
    }
    const onToggle = (event: Event) => {
      stop()
      if (stateOf(event) !== 'open') {
        menu.style.visibility = ''
        return
      }
      place()
      window.addEventListener('scroll', place, true)
      window.addEventListener('resize', place)
    }
    placeNow.current = place
    menu.addEventListener('beforetoggle', onBeforeToggle)
    menu.addEventListener('toggle', onToggle)
    return () => {
      placeNow.current = null
      menu.removeEventListener('beforetoggle', onBeforeToggle)
      menu.removeEventListener('toggle', onToggle)
      stop()
    }
  }, [hasMenu])

  const close = () => {
    // The caret first, onto the kebab, so the item's own handler already sees it there; then the menu
    // goes. Focus left inside a hiding popover would be handed back by the browser instead — after the
    // handler, too late for a delete that records where its caret was.
    moreRef.current?.focus()
    try {
      menuRef.current?.hidePopover?.()
    } catch {
      // Not showing, or no Popover API (the inline fallback): nothing to close.
    }
  }

  const moveIn = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!popoverSupported(menuRef.current)) return
    const list = itemsOf(menuRef.current)
    if (list.length === 0) return
    const at = list.indexOf(document.activeElement as HTMLElement)
    let next: number
    if (event.key === 'ArrowDown') next = (at + 1) % list.length
    else if (event.key === 'ArrowUp') next = (at - 1 + list.length) % list.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = list.length - 1
    else return
    event.preventDefault()
    list[next]?.focus()
  }

  const openFrom = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const menu = menuRef.current
    if (!popoverSupported(menu)) return
    event.preventDefault()
    if (locked || busy) return
    try {
      menu.showPopover()
    } catch {
      // Already showing: the caret still moves in.
    }
    // Without anchor positioning the menu waits hidden for its place (beforetoggle): place it now, or the
    // caret could not land in it.
    placeNow.current?.()
    const list = itemsOf(menu)
    ;(event.key === 'ArrowDown' ? list[0] : list[list.length - 1])?.focus()
  }

  const label = `More actions for ${name}`
  return (
    <div className="row-actions-group">
      {withClass(primary, 'row-action-primary')}
      {hasMenu && (
        <>
          <BusyButton
            ref={moreRef}
            type="button"
            className="button row-action-more"
            data-row-more
            aria-label={label}
            popoverTarget={menuId}
            busy={busy}
            inert={locked}
            onKeyDown={openFrom}
          >
            <Ellipsis size={16} aria-hidden="true" />
          </BusyButton>
          <div
            ref={menuRef}
            id={menuId}
            popover="auto"
            className="row-action-menu"
            role="group"
            aria-label={label}
            onClickCapture={close}
            onKeyDown={moveIn}
          >
            {items.map((item) => withClass(item, 'row-action-item'))}
            {items.length > 0 && dangerItem !== null && <div className="row-action-separator" role="separator" />}
            {dangerItem !== null && withClass(dangerItem, 'row-action-item row-action-danger')}
          </div>
        </>
      )}
    </div>
  )
}
