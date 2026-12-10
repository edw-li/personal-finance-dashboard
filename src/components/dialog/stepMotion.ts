import { flushSync } from 'react-dom'
import { EASE_OUT, MOTION_MS } from '../../theme/motion'
import { prefersReducedMotion } from '../useReducedMotion'
import { GLIDE_IGNORE } from './geometry'
import { snapshotDialog } from './snapshot'

/**
 * Stepping ‹ › in an explain dialog (2026-12-09 dialog polish spec §3.1, D44).
 *
 * A still copy of the outgoing content is laid over the content, the new selection commits synchronously
 * (`flushSync`), and then the copy fades out while moving 12px toward the side it leaves by, as the new content fades
 * in from 12px on the other side — both over --t-xfade, EASE_OUT, no fill. › is forward: the new content enters from
 * the right and the old leaves to the left; ‹ is the mirror. Figures cross-fade; none ever counts through values it
 * never had.
 *
 * - **The stage** is the host's parent: positioned, and a formatting context of its own (ChartCard's
 *   `.explain-stage`). The copy is an absolute box at its top-left, the host's own width — and an absolute box is a
 *   formatting context too, so the copy lays the content out exactly where the host does.
 * - **No queue.** A step during a running step cancels both animations, drops the old copy and starts again from what
 *   is on screen: the new copy leaves from the opacity and offset the content had reached. Holding an arrow key steps
 *   as fast as the key repeats and never builds a backlog.
 * - **A shorter selection.** The dialog's height glides to the new size (§1.4: --t-glide, EASE_OUT). The copy's own
 *   height glides down with it, clipped, so the outgoing content never hangs below the dialog's edge and the body
 *   never scrolls for a copy.
 * - **The copy is still** (spec §0): dialog/snapshot.ts's copy — field values, canvas pixels and scroll offsets
 *   carried; ids and lookups stripped — and `aria-hidden`, inert, deaf to the pointer, with no live region of its own,
 *   and out of the dialog's scroll-shadow measure (`data-glide-ignore`).
 *   At rest it is transparent: a copy of the dialog taken mid-step (an exit, a stacked slide) shows the new content
 *   alone. The live content, its polite figure included, is exactly what it would be without the effect.
 * - **No animation** under reduced motion or without `element.animate` (jsdom): the commit alone, as before.
 */

/** How far a step's content travels (spec §3.1): 12px, toward the side it leaves by. */
export const STEP_TRAVEL_PX = 12

interface Step {
  copy: HTMLElement
  animations: Animation[]
  timer: number
}

/** The step running on each host: at most one. */
const running = new WeakMap<HTMLElement, Step>()

/** Ends `host`'s running step, if it has one: its animations cancelled, its copy gone. */
function settle(host: HTMLElement): void {
  const step = running.get(host)
  if (step === undefined) return
  running.delete(host)
  window.clearTimeout(step.timer)
  for (const animation of step.animations) animation.cancel()
  step.copy.remove()
}

/** Where the content stands on screen: mid-step, the opacity and offset its entrance has reached (the computed style
 *  reads the running animation); at rest, whole and in place. */
function onScreen(host: HTMLElement): { opacity: number; translate: string } {
  if (!running.has(host)) return { opacity: 1, translate: 'none' }
  const style = window.getComputedStyle(host)
  const opacity = Number.parseFloat(style.opacity)
  return { opacity: Number.isFinite(opacity) ? opacity : 1, translate: style.translate || 'none' }
}

/** The outgoing content, still: what the host shows now, laid over it at its own width. */
function stillOf(host: HTMLElement, width: number): { copy: HTMLElement; restoreScroll: () => void } {
  const { node, restoreScroll } = snapshotDialog(host)
  // snapshot.ts marks a dialog's exit copy for dialog.css's exit; a step's copy has a motion of its own.
  node.classList.remove('is-leaving')
  node.classList.add('step-copy')
  // A passing picture, never content to scroll to: the dialog measures its scroll shadows without it
  // (geometry.ts). Set after the snapshot, which strips the data-* attributes it does not paint with.
  node.setAttribute(GLIDE_IGNORE, '')
  node.setAttribute('aria-hidden', 'true')
  node.setAttribute('inert', '')
  // Its words were said as they arrived: the copy is no live region again.
  for (const region of Array.from(node.querySelectorAll('[aria-live]'))) region.removeAttribute('aria-live')
  const style = node.style
  style.setProperty('position', 'absolute')
  style.setProperty('inset-block-start', '0')
  style.setProperty('inset-inline-start', '0')
  style.setProperty('width', `${width}px`)
  style.setProperty('margin', '0')
  style.setProperty('pointer-events', 'none')
  // Transparent at rest: only its animation shows it, so it never flashes back as the fade ends, and a copy of the
  // dialog taken mid-step carries none of it.
  style.setProperty('opacity', '0')
  return { copy: node, restoreScroll }
}

/**
 * Steps `host` to new content: `commit` renders it (the explain dialog's next selection). `direction` is the way of
 * travel — 1 for ›, -1 for ‹ — known at the call site.
 */
export function stepWithMotion(host: HTMLElement, direction: -1 | 1, commit: () => void): void {
  const stage = host.parentElement
  if (stage === null || typeof host.animate !== 'function' || prefersReducedMotion()) {
    settle(host)
    commit()
    return
  }
  const from = onScreen(host)
  settle(host)
  const before = stage.getBoundingClientRect().height
  const { copy, restoreScroll } = stillOf(host, host.getBoundingClientRect().width)
  stage.appendChild(copy)
  restoreScroll()
  try {
    flushSync(commit)
  } catch (error) {
    copy.remove()
    throw error
  }
  // The commit took the stage away (its dialog closed): there is nothing left to step.
  if (!stage.isConnected) {
    copy.remove()
    return
  }
  const after = stage.getBoundingClientRect().height
  const travel = STEP_TRAVEL_PX * direction
  const timing: KeyframeAnimationOptions = { duration: MOTION_MS.xfade, easing: EASE_OUT }
  const animations = [
    copy.animate([{ opacity: from.opacity, translate: from.translate }, { opacity: 0, translate: `${-travel}px 0` }], timing),
    host.animate([{ opacity: 0, translate: `${travel}px 0` }, { opacity: 1, translate: 'none' }], timing),
  ]
  if (after < before) {
    clipTo(copy, after)
    animations.push(copy.animate([{ height: `${before}px` }, { height: `${after}px` }], { duration: MOTION_MS.glide, easing: EASE_OUT }))
  }
  const step: Step = { copy, animations, timer: 0 }
  const end = () => {
    if (running.get(host) === step) settle(host)
  }
  animations[0].onfinish = end
  // A finish that never reports (the ghost's rule): the copy goes by the clock all the same.
  step.timer = window.setTimeout(end, Math.max(MOTION_MS.xfade, MOTION_MS.glide) + 50)
  running.set(host, step)
}

/** A shrinking copy rests at the new height, clipped: its glide ends where the dialog's does. */
function clipTo(copy: HTMLElement, height: number): void {
  copy.style.setProperty('height', `${height}px`)
  copy.style.setProperty('overflow', 'hidden')
}
