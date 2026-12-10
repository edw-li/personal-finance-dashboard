import { createContext, useCallback, useContext } from 'react'
import type { RefCallback } from 'react'

/**
 * A companion beside the dialogs (2026-12-09 dialog polish spec §8.2, D43; replaces D19): the guide's follow-along
 * panel stays live — readable, scrollable, clickable — while a dialog is open, so the reader can read step 3 while
 * filling in the dialog that step 2 opened.
 *
 * - **Inert others.** Under a dialog the provider makes the page inert, and a descendant cannot undo an ancestor's
 *   `inert`. With a live companion registered, `inert` goes instead on everything beside the path from the
 *   companion up to the page's root, `.detail-layout-content` — in the app, the companion's siblings in `.layout`:
 *   the skip link, the sidebar, `<main>`, the palette's root and the assistant. The path itself stays live.
 * - **Exactly what it set.** The provider keeps the list of what it made inert and takes `inert` off exactly those;
 *   an element something else made inert is never claimed, so it is never let go either.
 * - **Registration.** The companion's root registers while it is mounted and live (`useDialogCompanion`); either
 *   change re-applies the layers. With no live companion the whole page is inert, as before — and so it is under a
 *   modal dock, which the companion folds for.
 *
 * guideCompanion.css stands the live companion over the dim (z-index 18, between the dialog layer's 17 and the
 * reward popover's 19) and keeps the dialogs clear of it (the layer's band variables, spec §1.3).
 */

/** Registers a live companion with the provider; the function it returns unregisters it. */
export type RegisterDialogCompanion = (element: HTMLElement) => () => void

/** No provider, no inert page: there is nothing to keep live. */
export const DialogCompanionContext = createContext<RegisterDialogCompanion>(() => () => {})

/** The provider's set when no companion may stay live: no dialog is up (a modal dock takes the whole page). */
export const NO_COMPANIONS: ReadonlySet<HTMLElement> = new Set()

/**
 * The ref for a companion's root: registered while it is mounted and `active`, unregistered on unmount or when it
 * stops being active. The guide's companion is active while it is not paused — a paused one (the dock open) stays a
 * page element, under the dim with the page. A ref callback, not an effect on a ref object: the companion's root can
 * mount after the component's first render, and an effect would not hear of it.
 */
export function useDialogCompanion(active: boolean): RefCallback<HTMLElement> {
  const register = useContext(DialogCompanionContext)
  return useCallback((element: HTMLElement | null) => {
    if (element === null || !active) return undefined
    return register(element)
  }, [register, active])
}

/**
 * A companion going, or folding, with the caret in it while a dialog is open (D43): left alone, the caret would fall
 * to <body> behind the dim, so it goes to the top dialog itself — as a dialog newly on top takes it. Asked as the
 * companion unregisters, before the page is made inert again: React lets go of a ref before it takes the element out
 * of the document, so the caret is still where the reader left it.
 */
export function keepCaretInDialog(companion: HTMLElement, dialog: HTMLElement | null): void {
  if (dialog === null || !dialog.isConnected || !companion.contains(document.activeElement)) return
  dialog.focus({ preventScroll: true })
}

/**
 * Makes inert everything in `root` beside the paths from it down to the `keep` elements; the kept elements, their
 * ancestors and `root` itself stay live. Returns what is inert by this layer's say: `held` — what the last call
 * returned — reconciled. An element of `held` no longer beside a path gets its `inert` back off; one still beside a
 * path stays held (inert again if something took it off). An element already inert that is not in `held` was made
 * inert by something else: it is left exactly as it is, and in neither list.
 */
export function inertOthers(root: HTMLElement, keep: Iterable<HTMLElement>, held: readonly HTMLElement[] = []): HTMLElement[] {
  const path = new Set<Element>()
  for (const element of keep) {
    if (element === root || !root.contains(element)) continue
    for (let node: Element | null = element; node !== null && node !== root; node = node.parentElement) path.add(node)
  }
  const others = new Set<HTMLElement>()
  for (const node of path) {
    for (const sibling of Array.from(node.parentElement?.children ?? [])) {
      if (!path.has(sibling) && sibling instanceof HTMLElement) others.add(sibling)
    }
  }
  const mine = new Set(held)
  for (const element of held) {
    if (!others.has(element)) element.removeAttribute('inert')
  }
  const next: HTMLElement[] = []
  for (const element of others) {
    if (mine.has(element)) {
      if (!element.hasAttribute('inert')) element.setAttribute('inert', '')
      next.push(element)
    } else if (!element.hasAttribute('inert')) {
      element.setAttribute('inert', '')
      next.push(element)
    }
  }
  return next
}

/**
 * The page under the provider's layers (its applyLayers): `inert` makes the page inert — the whole of `content`, as
 * always, unless a `keep` element stands inside it, when everything beside the kept paths is inert instead
 * (`inertOthers`). Returns what it holds inert beside a companion, for the next call to reconcile; releasing the
 * page releases exactly those.
 */
export function inertPage(content: HTMLElement | null, inert: boolean, keep: ReadonlySet<HTMLElement>, held: readonly HTMLElement[]): HTMLElement[] {
  const kept = content === null || !inert ? [] : [...keep].filter((element) => element !== content && content.contains(element))
  if (content === null || kept.length === 0) {
    for (const element of held) element.removeAttribute('inert')
    content?.toggleAttribute('inert', inert)
    return []
  }
  content.removeAttribute('inert')
  return inertOthers(content, kept, held)
}
