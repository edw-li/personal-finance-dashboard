/**
 * Where a dialog sits, and how it changes size (2026-12-09 dialog polish spec §1; D27–D30).
 *
 * - **Center on open, then hold the top (D27).** On open the dialog is centered in the layer's content
 *   box. While open its top holds: a dialog that grows grows downward, and slides up only by as much as
 *   keeps its bottom a gutter clear of the layer's. A shrinking dialog keeps its top. The header's
 *   controls (‹ ›, ×, Back) therefore never move under the pointer between two clicks.
 * - **The settle window (D28).** For `MOTION_MS.fast` (the entrance) from the first frame it draws on top,
 *   every size change re-centers it instead: a <Dialog> without keepMounted renders its children a commit
 *   late, and content that lands with the entrance belongs to the opening. Counted from that frame, never
 *   from the attach: the later render can be a long synchronous one that runs before anything is drawn.
 * - **A resize re-centers.** A window resize, or the layer's box changing (the guide companion's band
 *   variables, D29), places it as on open, without a glide.
 * - **Every height change glides (D30).** A ResizeObserver watches the body's `.dialog-content` wrapper
 *   (and the header): their heights never depend on the dialog's own, so a glide never feeds the
 *   observer. The section's height animates from what it was to what it is, and a moved top glides by a
 *   transform FLIP. Both are Web Animations with no fill: once they end, the height is `auto` again and no
 *   transform is left on the dialog (spec §0). A change during a glide restarts it from what is on
 *   screen; a glide never queues.
 * - **Scroll shadows (§1.5).** `data-scroll-more` on the body names the edges it still hides ("top",
 *   "bottom"), as TableScroll's boxes do; dialog.css draws the shadows. They are never read while a glide
 *   runs: its start leaves them as they were, and its end reads them afresh. A box that a transient effect
 *   puts in the body (an outgoing copy, out of the flow) carries `data-glide-ignore`; while one is there,
 *   the content's own extent, not the body's scrollHeight, says whether more lies below.
 *
 * The top is a custom property on the section, `--dialog-top`, written here and never through React
 * props, so a provider re-render never resets it; dialog.css's fallback is the old top anchor. Nothing is
 * placed on the phone sheet (it has no top to choose), without a layout (jsdom) or without a
 * ResizeObserver (a dialog placed once could never correct for content that lands after it); the CSS
 * fallback stands there. Under reduced motion, or without `element.animate`, sizes and tops change at once.
 */
import { EASE_OUT, MOTION_MS } from '../../theme/motion'
import { prefersReducedMotion } from '../useReducedMotion'

/** dialog.css's sheet (D5): at this width a dialog fills the window, so there is nothing to place. */
export const SHEET_QUERY = '(max-width: 640px)'

/** dialog.css's `max(1rem, 6vh)`: the least room kept above and below a dialog. */
export function gutterPx(viewportH: number, rootFontPx: number): number {
  return Math.max(rootFontPx, 0.06 * viewportH)
}

/** The top that centers a dialog `h` tall in a layer `H` tall, never closer to the top than `gutter`. */
export function centeredTop(H: number, h: number, gutter: number): number {
  return Math.max(gutter, (H - h) / 2)
}

/** The hold rule: keep `top` unless the bottom would pass `H - gutter`; then slide up just enough. */
export function heldTop(top: number, H: number, h: number, gutter: number): number {
  return top + h > H - gutter ? Math.max(gutter, H - gutter - h) : top
}

export interface DialogGeometryParts {
  /** The dialog itself (`section.dialog`): placed, and glided. */
  section: HTMLElement
  /** The body's one wrapper (`.dialog-content`): what is measured. */
  content: HTMLElement
  /** `.dialog-body`, the part that scrolls: its edges say where the shadows go. */
  body: HTMLElement
  /** `.dialog-layer`: the box the dialog is placed in. */
  layer: HTMLElement
}

/** A CSS length in px as a number; anything else (auto, '', a test's missing value) is 0. */
function px(value: string | null | undefined): number {
  const parsed = Number.parseFloat(value ?? '')
  return Number.isFinite(parsed) ? parsed : 0
}

/** The layer's content box: its top in the viewport, and its height (D29: less any band). */
function layerBox(layer: HTMLElement): { top: number; height: number } {
  const style = getComputedStyle(layer)
  const padTop = px(style.paddingTop)
  return {
    top: layer.getBoundingClientRect().top + layer.clientTop + padTop,
    height: layer.clientHeight - padTop - px(style.paddingBottom),
  }
}

function rootFontPx(): number {
  return px(getComputedStyle(document.documentElement).fontSize) || 16
}

/** The mark of a box that a transient effect puts in a dialog's body while it plays (an outgoing copy
 *  crossfading out, out of the flow): it is not content, so the scroll shadows never count it. */
export const GLIDE_IGNORE = 'data-glide-ignore'

/** Whether the body hides content below what it shows. Its scrollHeight says so, with a 1px tolerance
 *  (fractional heights leave a fully scrolled body a hair short of it), unless a marked box sits in the
 *  body and stretches it: then the content's own extent decides, which no out-of-flow box adds to. */
function hidesBelow(body: HTMLElement, content: HTMLElement): boolean {
  if (body.scrollTop + body.clientHeight >= body.scrollHeight - 1) return false
  if (body.querySelector(`[${GLIDE_IGNORE}]`) === null) return true
  const view = body.getBoundingClientRect()
  return content.getBoundingClientRect().bottom > view.top + body.clientTop + body.clientHeight + 1
}

/** "More above" and "more below", as useScrollEdges names them. Reads only. */
function readEdges(body: HTMLElement, content: HTMLElement): string[] {
  const edges: string[] = []
  if (body.scrollTop > 0) edges.push('top')
  if (hidesBelow(body, content)) edges.push('bottom')
  return edges
}

/** As TableScroll's boxes carry them; removed outright when neither holds. */
function writeEdges(body: HTMLElement, edges: string[]): void {
  if (edges.length === 0) body.removeAttribute('data-scroll-more')
  else body.setAttribute('data-scroll-more', edges.join(' '))
}

/** Below half a pixel a glide would only blur the dialog's edges. */
const STILL = 0.5

/**
 * Places the dialog on top and keeps it placed until the returned cleanup runs. The provider calls it
 * from a layout effect each time a different dialog reaches the top, so the first painted frame is
 * already placed.
 */
export function attachDialogGeometry({ section, content, body, layer }: DialogGeometryParts): () => void {
  const sheet = typeof window.matchMedia === 'function' ? window.matchMedia(SHEET_QUERY) : null
  const Observer = typeof ResizeObserver === 'function' ? ResizeObserver : null
  // The settle window opens at the dialog's first frame: the observer's first delivery, or an animation
  // frame, whichever comes first (the frame callback runs before that frame's layout, the delivery after
  // it). An engine with no animation frames opens it at once: the timer alone, as a fallback. So does one
  // with no ResizeObserver, where nothing is placed and so nothing settles — no frame is asked for there:
  // jsdom's, asked for by every dialog a test opens and cancelled as it closes, left a later test's own
  // frame callback unrun (a calendar landing in the list view).
  let settling = true
  let settleTimer: number | undefined
  const openSettleWindow = () => {
    if (settleTimer !== undefined) return
    settleTimer = window.setTimeout(() => {
      settling = false
    }, MOTION_MS.fast)
  }
  const firstFrame = Observer !== null && typeof window.requestAnimationFrame === 'function' ? window.requestAnimationFrame(openSettleWindow) : null
  if (firstFrame === null) openSettleWindow()
  // Where this script last put the dialog (its --dialog-top), and the section's natural height then.
  let placedTop: number | null = null
  let placedHeight: number | null = null
  let glide: Animation[] | null = null

  // Never mid-glide: the body is between two sizes, and what an effect put in it for the change may still
  // be there. The glide's end reads them.
  const edges = () => {
    if (glide === null) writeEdges(body, readEdges(body, content))
  }

  const stopGlide = () => {
    if (glide === null) return
    const running = glide
    glide = null
    for (const animation of running) animation.cancel()
    section.classList.remove('is-gliding')
  }

  const unplace = () => {
    stopGlide()
    section.style.removeProperty('--dialog-top')
    placedTop = null
    placedHeight = null
  }

  /** `fits`: the body does not scroll at the end of the glide (measured at the section's natural height).
   *  Whether a glide started: a change under half a pixel starts none. */
  const startGlide = (from: { top: number; height: number }, to: { top: number; height: number }, fits: boolean): boolean => {
    const timing: KeyframeAnimationOptions = { duration: MOTION_MS.glide, easing: EASE_OUT }
    const animations: Animation[] = []
    if (Math.abs(from.height - to.height) >= STILL) {
      // Growing into a size that does not scroll: without this the body shows a scrollbar for the
      // glide's length. A glide that ends scrolling keeps its scrollbar, which belongs to the end state.
      if (to.height > from.height && fits) section.classList.add('is-gliding')
      animations.push(section.animate([{ height: `${from.height}px` }, { height: `${to.height}px` }], timing))
    }
    if (Math.abs(from.top - to.top) >= STILL) {
      animations.push(section.animate([{ transform: `translateY(${from.top - to.top}px)` }, { transform: 'none' }], timing))
    }
    if (animations.length === 0) return false
    glide = animations
    animations[0].onfinish = () => {
      if (glide !== animations) return
      glide = null
      section.classList.remove('is-gliding')
      edges()
    }
    return true
  }

  /** `center`: on open, on a resize, and through the settle window. Otherwise the hold rule, and a glide. */
  const reflow = (center: boolean) => {
    if (sheet?.matches === true || Observer === null) {
      unplace()
      edges()
      return
    }
    const box = layerBox(layer)
    if (!(box.height > 0)) {
      edges()
      return
    }
    // Where the dialog stands on screen now. A running glide is read where it is, then let go, so the
    // section shows its natural height again for the measure below.
    let from = placedTop === null || placedHeight === null ? null : { top: placedTop, height: placedHeight }
    if (glide !== null) {
      const rect = section.getBoundingClientRect()
      from = { top: rect.top - box.top, height: rect.height }
      stopGlide()
    }
    // Every read before any write, so the writes below never force another layout.
    const height = section.getBoundingClientRect().height
    const fits = body.scrollHeight <= body.clientHeight + 1
    const gutter = gutterPx(window.innerHeight, rootFontPx())
    const seen = readEdges(body, content)
    const recenter = center || settling || placedTop === null
    const top = Math.round(recenter ? centeredTop(box.height, height, gutter) : heldTop(placedTop ?? 0, box.height, height, gutter))
    placedTop = top
    placedHeight = height
    section.style.setProperty('--dialog-top', `${top}px`)
    const glides = !recenter && from !== null && !prefersReducedMotion() && typeof section.animate === 'function' && startGlide(from, { top, height }, fits)
    // A glide's start leaves the shadows as they were (its end reads them): the body is mid-change, and an
    // outgoing copy stretching it would flash "more below" for the glide's length.
    if (!glides) writeEdges(body, seen)
  }

  const onResize = () => reflow(true)
  const onScroll = () => edges()
  // The layer's own box changes with the window and with its band variables: either re-centers. The
  // content and the header are what a dialog's own changes move. (A test's stub may call back bare.)
  const observer = Observer === null ? null : new Observer((entries?: ResizeObserverEntry[]) => {
    openSettleWindow()
    reflow(entries?.some((entry) => entry.target === layer) === true)
  })
  observer?.observe(content)
  const header = section.querySelector<HTMLElement>(':scope > .dialog-header')
  if (header !== null) observer?.observe(header)
  observer?.observe(layer)
  window.addEventListener('resize', onResize)
  body.addEventListener('scroll', onScroll, { passive: true })
  reflow(true)

  return () => {
    if (firstFrame !== null) window.cancelAnimationFrame(firstFrame)
    window.clearTimeout(settleTimer)
    observer?.disconnect()
    window.removeEventListener('resize', onResize)
    body.removeEventListener('scroll', onScroll)
    stopGlide()
  }
}
