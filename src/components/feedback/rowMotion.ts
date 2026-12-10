import { EASE_OUT, MOTION_MS } from '../../theme/motion'
import { prefersReducedMotion } from '../useReducedMotion'

// Rows grow in and collapse out (2026-12-09 dialog polish spec §9.1, D46). A list's row arrives by
// unrolling into place and leaves by rolling up, and the rows below glide instead of jumping. WAAPI only:
// `clip-path` on the row, `translate` on the rows below, over --t-glide on the house curve. The rows below
// compose with `add`: two holds stack, and useReorder's own `transform` is never written here. Nothing
// moves under reduced motion, without element.animate (jsdom), on a row with no height, or while a drag
// holds the list; the row then simply appears and vanishes, as before this batch. Only a table row rolls
// up: any other row folds its own height away as it leaves (feedback.css), which carries everything after
// it, the content past its list included, where a clip would hold its box open until the reload.

/** Every animation this module starts carries this id, so a drag can find and cancel them (useReorder). */
export const ROW_MOTION_ID = 'row-motion'

/** A row that travels with the one above it: a review's open detail row (spec §9.1, "rows that come in
 *  twos"). It leaves with its review, and the rows below move up by both heights. */
const PAIR_ROW = 'tr.comp-review-detail'

const SHOWN = 'inset(0 0 0 0)'
const HIDDEN = 'inset(0 0 100% 0)'

/** The dialog layer, live or its exit copy: both are portaled straight into <body>. */
const DIALOG_LAYER = '.dialog-layer'

const GLIDE: KeyframeAnimationOptions = { id: ROW_MOTION_ID, duration: MOTION_MS.glide, easing: EASE_OUT }

/** A row that is rolling up, or held rolled up, until it really leaves. */
export interface RowCollapse {
  /**
   * The row stays after all: a refused request, or a reload that kept it. A row still in the document
   * unrolls back and the rows below glide back down. A row that has left lets go of whatever is left of
   * its collapse (its list went with it). Safe to call again, and after the row has left.
   */
  restore: () => void
  /** Settles once the collapse is over: 'left' (the row left the document), 'restored', or 'none' when
   *  nothing moved at all. */
  readonly done: Promise<'left' | 'restored' | 'none'>
}

/** Finds the row an add or an Undo will bring: a selector, or a function (null until it is there). */
export type RowFinder = string | (() => Element | null)

const STILL: RowCollapse = { restore: () => {}, done: Promise.resolve('none') }

/** A drag holds the list: useReorder marks its rows data-reorder for the whole of a drag (a pointer drag
 *  also marks the page). Row motion never runs under one. */
function dragHolds(row: Element): boolean {
  if (document.documentElement.classList.contains('reorder-active')) return true
  const list = row.parentElement
  return list !== null && Array.from(list.children).some((child) => child.hasAttribute('data-reorder'))
}

function moves(row: Element): row is HTMLElement {
  return row instanceof HTMLElement && typeof row.animate === 'function' && !prefersReducedMotion() && !dragHolds(row)
}

function unitOf(row: HTMLElement): HTMLElement[] {
  const next = row.nextElementSibling
  return next instanceof HTMLElement && next.matches(PAIR_ROW) ? [row, next] : [row]
}

/** What follows `last` in its list: its own later siblings, then, for a table row, the rows of the
 *  table's later row groups: its later bodies (Settings' accounts keep one <tbody> per group) and its
 *  foot (ESPP's lots end on their Held and Sold totals, which have no rule of their own above them). */
function* rowsAfter(last: Element): Generator<HTMLElement> {
  for (let next = last.nextElementSibling; next !== null; next = next.nextElementSibling) {
    if (next instanceof HTMLElement) yield next
  }
  const group = last.parentElement
  if (group === null || group.tagName !== 'TBODY') return
  for (let later = group.nextElementSibling; later !== null; later = later.nextElementSibling) {
    if (later.tagName !== 'TBODY' && later.tagName !== 'TFOOT') continue
    for (const next of Array.from(later.children)) if (next instanceof HTMLElement) yield next
  }
}

interface Geometry {
  unit: HTMLElement[]
  heights: number[]
  /** How far the rows below move: from the unit's top to the next row's (its gap included). */
  shift: number
  followers: HTMLElement[]
}

/**
 * The unit (the row, and its pair row), each part's height, and the rows below that move — measured as
 * they stand. Only a list that stacks glides: the next row must start under the unit, in its column (a
 * wrap of chips does not). Rows that cannot reach the window during the glide stay put (a long ledger's
 * far end), so a capped list of hundreds animates only what can be seen. Null for a row with no height.
 */
function measure(row: HTMLElement): Geometry | null {
  const unit = unitOf(row)
  const rects = unit.map((part) => part.getBoundingClientRect())
  const heights = rects.map((rect) => rect.height)
  const total = heights.reduce((sum, height) => sum + height, 0)
  if (!(total > 0)) return null
  const { top, left } = rects[0]
  const followers: HTMLElement[] = []
  let shift = 0
  for (const next of rowsAfter(unit[unit.length - 1])) {
    const rect = next.getBoundingClientRect()
    if (followers.length === 0) {
      if (Math.abs(rect.left - left) >= 1 || rect.top < top + total - 1) break
      shift = rect.top - top
    }
    if (rect.top - shift > window.innerHeight) break
    followers.push(next)
  }
  return { unit, heights, shift: Math.round(shift * 100) / 100, followers }
}

/**
 * The clip for part `index` of a unit, as one edge sweeping the whole unit: out, from its foot up; in,
 * from its top down. Each part clips only while the edge crosses it, so a review and its detail row roll
 * up as one block and the edge meets the rows below at every frame (they move by the same eased
 * progress). Offsets are in eased progress, so the edge is exact under EASE_OUT.
 */
export function wipeFrames(heights: readonly number[], index: number, way: 'in' | 'out'): Keyframe[] {
  const total = heights.reduce((sum, height) => sum + height, 0)
  const start = heights.slice(0, index).reduce((sum, height) => sum + height, 0) / total
  const end = start + heights[index] / total
  const points: [number, string][] = way === 'out'
    ? [[0, SHOWN], [1 - end, SHOWN], [1 - start, HIDDEN], [1, HIDDEN]]
    : [[0, HIDDEN], [start, HIDDEN], [end, SHOWN], [1, SHOWN]]
  const frames: Keyframe[] = []
  for (const [offset, clipPath] of points) {
    const at = Math.round(offset * 1e4) / 1e4
    const last = frames.at(-1)
    if (last !== undefined && last.offset === at && last.clipPath === clipPath) continue
    frames.push({ clipPath, offset: at })
  }
  return frames
}

function slide(from: number, to: number): Keyframe[] {
  return [{ translate: `0px ${from}px` }, { translate: `0px ${to}px` }]
}

/** The grow's animations on `geometry`: the unit unrolls and the rows below come down from `-shift`. */
function unroll(geometry: Geometry, options: KeyframeAnimationOptions): Animation[] {
  const { unit, heights, shift, followers } = geometry
  return [
    ...unit.map((part, index) => part.animate(wipeFrames(heights, index, 'in'), options)),
    ...(shift === 0 ? [] : followers.map((next) => next.animate(slide(-shift, 0), { ...options, composite: 'add' }))),
  ]
}

/** Whether `animation` has moved yet. One that has not (a refusal in the frame its roll-up began) is
 *  cancelled, never reversed: reversed at time 0, an animation first seeks to its end (the spec's
 *  auto-rewind), which snaps the row shut before it unrolls (measured in Edge 158). */
function underway(animation: Animation): boolean {
  const time = animation.currentTime
  return typeof time === 'number' && time > 0
}

/**
 * Roll a table `row` up while the rows below move up by its height, and hold it there (`fill: 'forwards'`)
 * until it really leaves, whenever that is (the list reloads after the request). A MutationObserver sees it
 * go: in that microtask, after the commit and before paint, the rows below let go of their offset, and
 * their natural place is where they were drawn, so nothing jumps. It watches the row's list from one level
 * up, so a row group that empties and goes whole (a tbody) is seen too. Call it before `data-leaving` goes
 * on, so the row is measured as it stands. Any other row is left to its fold in feedback.css (the header
 * above says why).
 */
export function collapseOut(row: Element): RowCollapse {
  if (!(row instanceof HTMLTableRowElement) || !moves(row)) return STILL
  const geometry = measure(row)
  if (geometry === null) return STILL
  const { unit, heights, shift, followers } = geometry
  const hold: KeyframeAnimationOptions = { ...GLIDE, fill: 'forwards' }
  const animations = [
    ...unit.map((part, index) => part.animate(wipeFrames(heights, index, 'out'), hold)),
    ...(shift === 0 ? [] : followers.map((next) => next.animate(slide(0, -shift), { ...hold, composite: 'add' }))),
  ]
  let settle!: (how: 'left' | 'restored') => void
  const done = new Promise<'left' | 'restored'>((resolve) => {
    settle = resolve
  })
  let observer: MutationObserver | null = null
  let over = false
  const finish = (how: 'left' | 'restored') => {
    if (over) return
    over = true
    observer?.disconnect()
    settle(how)
  }
  const leave = () => {
    for (const animation of animations) animation.cancel()
    finish('left')
  }
  const scope = row.parentElement?.parentElement ?? row.parentElement
  if (scope !== null && typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver(() => {
      if (!row.isConnected || !scope.contains(row)) leave()
    })
    observer.observe(scope, { childList: true, subtree: true })
  }
  let restoring = false
  const restore = () => {
    if (over || restoring) return
    if (!row.isConnected) {
      leave()
      return
    }
    restoring = true
    observer?.disconnect()
    // Unrolled back over the glide from wherever the roll-up got to. An animation that has not moved yet
    // (underway) is cancelled instead, and so is every one once motion is reduced (switched on while the
    // request ran): the row is simply back at once.
    const back = prefersReducedMotion()
      ? []
      : animations.filter((animation) => animation.playState !== 'idle' && underway(animation))
    for (const animation of animations) if (!back.includes(animation)) animation.cancel()
    for (const animation of back) animation.reverse()
    // A reversed forwards fill ends in its before phase and shows nothing; the effects go once it is back.
    void Promise.all(back.map((animation) => animation.finished.catch(() => undefined))).then(() => {
      for (const animation of animations) animation.cancel()
      finish('restored')
    })
  }
  return { restore, done }
}

/**
 * Unroll `row` top-down while the rows below come down from where they stood (`translate(0, -height)`).
 * No fill: the row ends as it is. For a row that has just appeared; one long on screen has nothing to
 * unroll from.
 */
export function growIn(row: Element): void {
  if (!moves(row) || !row.isConnected) return
  const geometry = measure(row)
  if (geometry !== null) unroll(geometry, GLIDE)
}

/** Cancel the row motion running on `element` (useReorder, as a drag lifts: its own transforms rule). */
export function cancelRowMotion(element: Element): void {
  if (typeof element.getAnimations !== 'function') return
  for (const animation of element.getAnimations()) if (animation.id === ROW_MOTION_ID) animation.cancel()
}

/** Whether `row` arrived under the dim: a dialog layer (or its exit copy) is on screen and the row is not
 *  inside one. A row inside a dialog (the budget editor's history) is in front of the reader. */
function underDim(row: Element): boolean {
  return document.querySelector(DIALOG_LAYER) !== null && row.closest(DIALOG_LAYER) === null
}

/**
 * Hold a row that arrived under the dim rolled up, the rows below where they stood: the grow's own
 * animations, paused at their start (`fill: 'both'`, so the first frame stands in any phase). Once no
 * dialog layer remains (the live one and its exit copy gone), they are dropped and the row grows in,
 * measured afresh. That is the moment the held landing (useRecordFeedback, the inline landings) flashes
 * the row, so it unrolls as its flash starts. A row that leaves during the hold (its add undone from the
 * toast while the dialog stays open) drops it at once: the rows below must not keep the room it would
 * have taken. Its list is watched from one level up, as collapseOut's is. Returns the hold's drop, or
 * null when nothing was held.
 */
function holdUnderDim(row: Element): (() => void) | null {
  if (!moves(row)) return null
  const geometry = measure(row)
  if (geometry === null) return null
  const held = unroll(geometry, { ...GLIDE, fill: 'both' })
  for (const animation of held) animation.pause()
  const lift = new MutationObserver(() => {
    if (!row.isConnected) {
      drop()
      return
    }
    if (document.querySelector(DIALOG_LAYER) !== null) return
    drop()
    growIn(row)
  })
  function drop() {
    lift.disconnect()
    for (const animation of held) animation.cancel()
  }
  lift.observe(document.body, { childList: true })
  const scope = row.parentElement?.parentElement ?? row.parentElement
  if (scope !== null && scope !== document.body) lift.observe(scope, { childList: true, subtree: true })
  return drop
}

/** Whether `row` itself, or an ancestor of it, is among the nodes these records added. */
function arrived(records: readonly MutationRecord[], row: Element): boolean {
  return records.some((record) => Array.from(record.addedNodes).some((node) => node === row || node.contains(row)))
}

/**
 * Arm the grow for a row that is about to arrive: a page calls it as it saves an add (or an Undo as it
 * brings a row back), before the reload that renders the row. It returns at once, and watches the
 * document. The row counts once it is among the nodes a mutation added; an element `find` already
 * answered with at the call is never it. With no dialog layer on screen it grows in the microtask it
 * appears in; under the dim it is held rolled up until the last layer goes (holdUnderDim). Gives up
 * after `timeoutMs` with no row. Returns a disarm, which also drops a hold.
 */
export function armGrowIn(find: RowFinder, { timeoutMs = 5000 }: { timeoutMs?: number } = {}): () => void {
  if (
    typeof MutationObserver === 'undefined'
    || typeof document.body?.animate !== 'function'
    || prefersReducedMotion()
  ) return () => {}
  const lookup = typeof find === 'string' ? () => document.querySelector(find) : find
  const before = lookup()
  let dropHold: (() => void) | null = null
  const appear = new MutationObserver((records) => {
    const row = lookup()
    if (row === null || row === before || !row.isConnected || !arrived(records, row)) return
    stop()
    if (underDim(row)) dropHold = holdUnderDim(row)
    else growIn(row)
  })
  appear.observe(document.body, { childList: true, subtree: true })
  const timer = window.setTimeout(stop, timeoutMs)
  function stop() {
    appear.disconnect()
    window.clearTimeout(timer)
  }
  return () => {
    stop()
    dropHold?.()
  }
}
