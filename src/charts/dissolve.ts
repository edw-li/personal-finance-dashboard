import { EASE_OUT, MOTION_MS } from '../theme/motion'

// A chart that changes VIEW (a chart-local mode control: by group, by owner, share %) used to be
// cut to the new picture in one frame, while the control that asked for it was still gliding. Here
// the old picture dissolves into the new one over the same beat.
//
// It is a true cross-dissolve, not one picture faded over another: the two are ADDED at weights
// that sum to one (the outgoing copy at 1 − p with `plus-lighter`, the live canvas at p, inside an
// isolated group). A pixel that is the same in both pictures (the axes, the grid, a total line
// both views share) therefore keeps exactly its colour and its alpha all the way through and
// appears to hold still, which is the point: same total, different split. A plain fade-over
// would thicken every translucent shared pixel at the start and thin it mid-way.
//
// Nothing about the chart's option is touched; the engine repaints exactly as it did before.

/** What a dissolve needs of a chart: its host, and a copy of the picture it is showing. */
export interface Dissolvable {
  getDom(): HTMLElement
  renderToCanvas(opts?: { backgroundColor?: string }): HTMLCanvasElement
}

interface Running {
  leaving: HTMLCanvasElement
  fades: Animation[]
}

const running = new WeakMap<HTMLElement, Running>()

const supported = () =>
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('mix-blend-mode', 'plus-lighter') &&
  typeof Element.prototype.animate === 'function'

/** The picture the reader is looking at now, to dissolve FROM. Take it before the repaint.
 *  null when it cannot be had (no blend support, nothing drawn): the caller then repaints as it
 *  always did, a cut. */
export function holdPicture(chart: Dissolvable): HTMLCanvasElement | null {
  if (!supported()) return null
  let shot: HTMLCanvasElement
  try {
    shot = chart.renderToCanvas({ backgroundColor: 'transparent' })
  } catch {
    return null
  }
  if (shot.width === 0 || shot.height === 0) return null
  const current = running.get(chart.getDom())
  if (current === undefined) return shot
  // A second change mid-dissolve: what is on screen is neither picture but their sum at the
  // weights of this instant, so that sum is what the next dissolve leaves from. Anything else
  // would jump.
  const weight = Number(getComputedStyle(current.leaving).opacity)
  const ctx = Number.isFinite(weight) ? document.createElement('canvas').getContext('2d') : null
  if (ctx === null) return shot
  ctx.canvas.width = shot.width
  ctx.canvas.height = shot.height
  ctx.globalCompositeOperation = 'lighter'
  ctx.globalAlpha = 1 - weight
  ctx.drawImage(shot, 0, 0)
  ctx.globalAlpha = weight
  ctx.drawImage(current.leaving, 0, 0, shot.width, shot.height)
  return ctx.canvas
}

/** Dissolve from `leaving` (holdPicture's) to what the chart has just painted. */
export function dissolve(chart: Dissolvable, leaving: HTMLCanvasElement): void {
  const host = chart.getDom()
  // The engine's own root: the canvases, and nothing else of the host's (its tooltip stays out).
  const live = host.firstElementChild
  if (!(live instanceof HTMLElement)) return
  endDissolve(host)
  leaving.setAttribute('aria-hidden', 'true')
  leaving.style.cssText =
    'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;mix-blend-mode:plus-lighter;'
  // The copy is laid over the host, so the host has to be what it is positioned against. (The
  // engine sets the same thing itself the first time it draws a tooltip.)
  const position = getComputedStyle(host).position
  if (position === 'static' || position === '') host.style.position = 'relative'
  // The sum must be taken between these two alone, then laid on the card as one picture.
  host.style.isolation = 'isolate'
  live.after(leaving)
  // One clock and one curve for both, or the weights would not sum to one.
  const timing: KeyframeAnimationOptions = { duration: MOTION_MS.page, easing: EASE_OUT, fill: 'both' }
  const fades = [
    leaving.animate([{ opacity: 1 }, { opacity: 0 }], timing),
    live.animate([{ opacity: 0 }, { opacity: 1 }], timing),
  ]
  running.set(host, { leaving, fades })
  fades[0].finished.then(
    () => {
      if (running.get(host)?.leaving === leaving) endDissolve(host)
    },
    () => {}, // cancelled by endDissolve, which has already tidied up
  )
}

/** Drop a dissolve where it stands and show the live picture whole (a dispose, a newer one). */
export function endDissolve(host: HTMLElement): void {
  const current = running.get(host)
  if (current === undefined) return
  running.delete(host)
  for (const fade of current.fades) fade.cancel()
  current.leaving.remove()
  host.style.isolation = ''
}

/** Is a dissolve on screen for this host? (tests, and a caller that must not start an entrance
 *  under one) */
export function dissolving(host: HTMLElement): boolean {
  return running.has(host)
}
