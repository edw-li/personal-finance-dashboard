import { useImperativeHandle, useLayoutEffect, useRef } from 'react'
import type { ButtonHTMLAttributes, MouseEvent, Ref } from 'react'
import { CHECK_PATH, CHECK_VIEW_BOX, SUCCESS_LABEL } from './successMark'
import '../panels.css'
import './feedback.css'

export type BusyButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** This button's own action is in flight: a spinner, aria-busy, and quiet. */
  busy?: boolean
  /** The label while busy (the width stays locked to the idle width — see the lock below). */
  busyLabel?: string
  /** Its save has just landed (2026-12-09 dialog polish spec §6.2): filled --positive, a check drawn where the
   *  spinner was, and `successLabel` for words — and quiet, as a saved Save is. SaveButton's `beat` holds it for
   *  MOTION_MS.beat. The accessible name stays the button's own (the word is hidden from assistive tech):
   *  SaveStatus and the page's landing already say that the save landed. */
  success?: boolean
  /** The word the success look says; default "Saved". Rendered as `data-success-label` too, which is what a
   *  dialog's exit copy says on this button when its save closes the dialog (dialog/successBeat.ts). */
  successLabel?: string
  /** Another action is in flight: quiet, label unchanged. NOT the HTML `inert` attribute — that would
   *  take the button out of the focus order, the one thing this component exists to prevent. */
  inert?: boolean
  /** React 19 ref-as-prop, for a caller that hands focus back to this button. */
  ref?: Ref<HTMLButtonElement>
}

/** The least padding left on each side when busy content spills into it. */
const SPILL_FLOOR_PX = 2

/**
 * The house button for anything that runs a request (2026-09-25 polish spec D3, §6.3; contract C3).
 * It never sets the native `disabled` attribute: a disabled button drops the focus it holds, and focus
 * must never fall to <body> mid-save. It goes quiet instead — `aria-disabled="true"` while busy, inert
 * or asked to (`aria-disabled`, or a `disabled` prop, honoured the same way) — and a click or a form
 * submit is swallowed while quiet. Busy draws a spinner before the label and holds the idle width.
 *
 * Pass the house `.button` class: its inline-flex row is what lets the spinner spill evenly into the
 * paddings while the idle width is held to the pixel. Without a flex row only the min-width holds, so
 * the button may grow while busy (feedback.css still gives it the quiet and busy looks).
 */
export default function BusyButton({
  busy = false,
  busyLabel,
  success = false,
  successLabel = SUCCESS_LABEL,
  inert = false,
  disabled = false,
  className,
  children,
  onClick,
  ref,
  ...rest
}: BusyButtonProps) {
  const own = useRef<HTMLButtonElement>(null)
  // The width the button stands at when nothing is in flight — read by the lock below.
  const idleWidth = useRef(0)
  useImperativeHandle(ref, () => own.current as HTMLButtonElement, [])

  const asked = rest['aria-disabled']
  const quiet = busy || success || inert || disabled || asked === true || asked === 'true'
  // Busy and saved are one at a time; a save that has landed is no longer in flight.
  const spinning = busy && !success

  // The idle width, measured at mount and whenever the idle button resizes (a label change, a density
  // switch, a late font). The observer's border box is the laid-out width, which the press transform
  // (.button:active's scale) never touches; without ResizeObserver (jsdom) the mount measure stands.
  // Never while busy or saved: those faces are held to this width, not measured for it.
  useLayoutEffect(() => {
    const el = own.current
    if (el === null) return
    const held = () => el.getAttribute('aria-busy') === 'true' || el.classList.contains('is-success')
    if (!held()) idleWidth.current = el.getBoundingClientRect().width
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      if (held()) return
      idleWidth.current = entry?.borderBoxSize?.[0]?.inlineSize ?? el.getBoundingClientRect().width
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // While busy — and while saved, whose check takes the spinner's place — hold the idle width: min-width
  // always (a shorter busy label never shrinks the button), and the max-width too wherever the button's own
  // padding can take the extra content — the spinner — on a flex row, centred (feedback.css), so it spills
  // evenly into both sides; a row that is not flex could only overflow one way. A busy label too long for
  // the padding grows the button rather than clip. What was there before comes back when the work ends.
  useLayoutEffect(() => {
    const el = own.current
    const width = idleWidth.current
    if ((!busy && !success) || el === null || width <= 0) return
    const before = { min: el.style.minWidth, max: el.style.maxWidth }
    el.style.minWidth = `${width}px`
    const spill = (el.getBoundingClientRect().width - width) / 2
    if (spill > 0) {
      const style = getComputedStyle(el)
      const room = Math.min(parseFloat(style.paddingLeft) || 0, parseFloat(style.paddingRight) || 0)
      if (style.display.endsWith('flex') && spill <= room - SPILL_FLOOR_PX) el.style.maxWidth = `${width}px`
    }
    return () => {
      el.style.minWidth = before.min
      el.style.maxWidth = before.max
    }
  }, [busy, busyLabel, success])

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (quiet) {
      // Swallowed the way a disabled button swallows it: no default action (a submit button's form
      // never submits) and no bubbling to a clickable row around it.
      event.preventDefault()
      event.stopPropagation()
      return
    }
    onClick?.(event)
  }

  const classes = className === undefined ? 'busy-button' : `${className} busy-button`
  return (
    <button
      {...rest}
      ref={own}
      className={success ? `${classes} is-success` : classes}
      aria-busy={spinning ? true : undefined}
      aria-disabled={quiet ? true : undefined}
      data-success-label={successLabel}
      onClick={handleClick}
    >
      {/* Saved: the check draws in the spinner's cell as the spinner goes (successMark.ts is the same markup as DOM,
          for a dialog's exit copy). */}
      {success ? (
        <span className="busy-mark" aria-hidden="true">
          <span className="busy-spinner" aria-hidden="true" />
          <svg className="busy-check" viewBox={CHECK_VIEW_BOX} aria-hidden="true" focusable="false">
            <path d={CHECK_PATH} pathLength={1} />
          </svg>
        </span>
      ) : spinning && <span className="busy-spinner" aria-hidden="true" />}
      <span className="busy-button-label">
        {success ? (
          <>
            <span aria-hidden="true">{successLabel}</span>
            <span className="visually-hidden">{children}</span>
          </>
        ) : spinning && busyLabel !== undefined ? busyLabel : children}
      </span>
    </button>
  )
}
