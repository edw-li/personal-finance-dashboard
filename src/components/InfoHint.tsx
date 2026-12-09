import { Info } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import './panels.css'

// The bubble's max-width, kept in step with panels.css: the flip decision is "would the
// widest it can get run off the right edge?", so the number has to be the CSS one.
const BUBBLE_MAX_PX = 280

// The floor of the height guess: a short hint's five lines + padding. Over-estimating only
// sends a borderline hint downward, which is readable; under-estimating hides it under the row,
// or runs it off the top of the window.
const BUBBLE_EST_H_PX = 96
// A long hint is guessed by its length (2026-12-08 manage tabs: the spending categories' rules
// moved into their ⓘ, ~900 characters). The bubble's text box, kept in step with panels.css
// .info-hint-bubble: 280px less 0.65rem padding and a 1px border each side, at 0.78rem × 1.45.
// Characters per line are counted LOW on purpose (a wrapped word wastes the end of its line),
// so the guess runs tall, which is the safe side.
const BUBBLE_CHARS_PER_LINE = 38
const BUBBLE_LINE_PX = 18.1 // 0.78rem × 1.45
const BUBBLE_CHROME_PX = 18 // 0.5rem padding twice + 1px border twice

/** How tall the bubble will stand for `text`, guessed before it paints (no measure-then-flip
 *  flash): never under the five-line floor, longer hints by their length. */
function bubbleHeightEstimate(text: string): number {
  const lines = Math.ceil(text.length / BUBBLE_CHARS_PER_LINE)
  return Math.max(BUBBLE_EST_H_PX, lines * BUBBLE_LINE_PX + BUBBLE_CHROME_PX)
}
// The scope row (shell.css: position: sticky; top: 0; z-index: 8) covers the top of the
// page while pinned, so "does it fit above?" has to mean "above the ROW". This measurement
// is the fix, not the bubble's z-index: the scroll-reveal transform makes every card its own
// stacking context, so a bubble inside a card can never out-paint the row.
const STUCK_ROW_SELECTOR = '.page-frame-scope'
// Inside a dialog (2026-12-09 dialog surfaces spec §10.1, review decision I11) the body is the box
// that clips the bubble (dialog.css: overflow auto), and the scope row lies under the scrim: the
// body's edges are the ones to clear.
const DIALOG_BODY_SELECTOR = '.dialog-body'
const EDGE_GAP_PX = 8 // air between the bubble and whatever it must clear

/** The button's NAME: four words, so the sentence is read once — as the bubble, through
 *  `aria-describedby`. The whole sentence here made a reader say it twice (spec §8). */
export function hintLabel(text: string): string {
  const words = text.split(/\s+/).filter((w) => w !== '')
  return words.length <= 4 ? `About ${text}` : `About ${words.slice(0, 4).join(' ')}…`
}

// A pointer crossing a row of tiles must not strobe three bubbles on its way past.
const HOVER_DELAY_MS = 150

// The ⓘ beside titles and tile labels. A real disclosure now (2026-09-03 shell spec §13):
// hover opens after a beat, click PINS it (the text is often two lines — the pointer has to
// be free to leave), Escape and an outside click unpin, and the bubble flips to the left
// when it would run off the viewport's right edge. The old pure-CSS ::after could express
// none of that and clipped on every right-hand card.
export default function InfoHint({ text }: { text: string }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [flip, setFlip] = useState(false)
  const [below, setBelow] = useState(false)
  const wrapRef = useRef<HTMLSpanElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Measured HERE, in the open path, not in an effect: the wrapper is already laid out
  // (only the bubble is conditional), so the side is decided before the bubble ever
  // paints — no flash on the wrong edge, and no setState from an effect body.
  const openNow = useCallback(() => {
    const el = wrapRef.current
    if (el !== null) {
      const rect = el.getBoundingClientRect()
      const body = el.closest(DIALOG_BODY_SELECTOR)?.getBoundingClientRect()
      setFlip(rect.left + BUBBLE_MAX_PX > (body?.right ?? window.innerWidth))
      // Its BOTTOM edge, not its height: that is the y the bubble has to clear, and the two
      // are only equal while the row is pinned at 0. Measured, not assumed — pages without a
      // scope row (Settings) have nothing to clear.
      const row = body?.top ?? document.querySelector(STUCK_ROW_SELECTOR)?.getBoundingClientRect().bottom ?? 0
      setBelow(rect.top < bubbleHeightEstimate(text) + row + EDGE_GAP_PX)
    }
    setOpen(true)
  }, [text])

  const cancelPending = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = null
  }, [])

  const show = () => {
    cancelPending()
    timer.current = setTimeout(openNow, HOVER_DELAY_MS)
  }

  const hide = () => {
    cancelPending()
    if (!pinned) setOpen(false)
  }

  // A hover that scheduled an open and then unmounted (a page swap under the pointer)
  // would otherwise fire setState into a dead tree.
  useEffect(() => cancelPending, [cancelPending])

  useEffect(() => {
    if (!open) return
    const el = wrapRef.current
    // Claimed, in the capture phase (review decision M4): Escape closes the bubble and nothing else —
    // the dialog or dock it sits in yields to a claimed key, and would otherwise close with it. The
    // capture phase because their listener is on the document, which a window bubble listener follows.
    // A bubble pinned before a dialog opened over it sits in the inert page (review M-1): it goes
    // quietly, and the key goes on to the dialog, or to a confirm question over it.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return
      if (el === null || el.closest('[inert]') === null) e.preventDefault()
      setPinned(false)
      setOpen(false)
    }
    // mousedown, not click: the bubble goes away as the next gesture BEGINS, so a click
    // aimed at something behind it never lands on a stale overlay.
    const onDown = (e: MouseEvent) => {
      if (el !== null && !el.contains(e.target as Node)) {
        setPinned(false)
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('mousedown', onDown)
    }
  }, [open])

  return (
    <span ref={wrapRef} className="info-hint-wrap" onMouseEnter={show} onMouseLeave={hide}>
      <button
        type="button"
        className="info-hint"
        aria-label={hintLabel(text)}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onFocus={openNow}
        onBlur={() => {
          if (!pinned) setOpen(false)
        }}
        onClick={() => {
          setPinned((p) => !p)
          openNow()
        }}
      >
        <Info size={13} aria-hidden="true" />
      </button>
      {open && (
        <span
          id={id}
          role="tooltip"
          className={`info-hint-bubble${flip ? ' is-flipped' : ''}${below ? ' is-below' : ''}`}
        >
          {text}
        </span>
      )}
    </span>
  )
}
