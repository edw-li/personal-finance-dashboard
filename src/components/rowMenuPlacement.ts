// RowActions' fixed-position fallback (2026-12-16 secondary tabs UX spec §3.2), apart from the component so
// the component file exports components only (react-refresh).

export interface MenuAnchor { top: number; bottom: number; left: number; right: number }

/** The gap between the kebab and its menu, and the least room the menu keeps from the viewport's edges. */
const GAP = 4
const EDGE = 8

/**
 * Where the open menu goes when CSS anchor positioning is not there (spec §3.2): `position: fixed`,
 * under the kebab with its right edge on the kebab's (the anchored rule's `bottom span-left`), flipped
 * above when it does not fit below and does fit above, and kept inside the viewport's sides. A menu
 * taller than the viewport is pinned to the top margin. Pure: viewport coordinates in (the viewport as
 * `documentElement.clientWidth` / `clientHeight`, scrollbars excluded), `top` / `left` out.
 */
export function placeRowMenu(
  anchor: MenuAnchor,
  menu: { width: number; height: number },
  viewport: { width: number; height: number },
): { top: number; left: number } {
  const below = anchor.bottom + GAP
  const above = anchor.top - GAP - menu.height
  const fitsBelow = below + menu.height <= viewport.height - EDGE
  const top = menu.height > viewport.height - 2 * EDGE ? EDGE : !fitsBelow && above >= EDGE ? above : below
  const right = viewport.width - EDGE - menu.width
  const left = Math.max(EDGE, Math.min(anchor.right - menu.width, right))
  return { top, left }
}
