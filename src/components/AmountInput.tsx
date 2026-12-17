import { useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { canonicalAmount, isAmount, parseAmount } from '../utils/amount'
import { formatCurrency, formatShares } from '../utils/format'
import { isPlainDecimal, shiftPoint } from '../utils/percent'
import './panels.css'

export type AmountKind = 'money' | 'shares' | 'percent' | 'count' | 'plain'

// The blurred echo per kind — display-only, never state, never the wire (spec §3.3).
function echoOf(kind: AmountKind, canonical: string): string {
  if (kind === 'money') return formatCurrency(canonical)
  if (kind === 'shares') return formatShares(canonical)
  // A COUNT is a whole number of things (paychecks so far this year), and its column is a
  // Numeric(14,4) like every other: "20.0000" off the wire has to read as "20". shiftPoint
  // by zero places is exactly "keep every digit, drop the trailing zeros" — the same string
  // math the percent boxes convert with, so no float ever sees a count either.
  if (kind === 'count') return isPlainDecimal(canonical) ? shiftPoint(canonical, 0) : canonical
  // A half-typed "13." would echo as "13.%"; the orphan point is display noise, so it is
  // dropped HERE only — parseAmount keeps "13." verbatim in state (idempotence contract).
  if (kind === 'percent') return `${canonical.replace(/\.$/, '')}%`
  return canonical
}

// The text a box parses. A percent box reads ONE trailing "%" ("12.5%", "6.25 %") as its own
// unit — its blurred echo prints that very sign — so the typed sign is the same number, never an
// "invalid entry", and blur drops it. "12.5%%" or "%12.5" stay as typed, for the form to name.
function parseable(kind: AmountKind, value: string): string {
  return kind === 'percent' ? value.trim().replace(/\s*%$/, '') : value
}

/**
 * The shared money/decimal box (spec 2026-08-21 §3.3/§3.4): select-all on focus,
 * canonicalize on commit, formatted echo while blurred, Escape-revert — plus the
 * data-entry-scope keyboard protocol. State stays the PARENT's raw string (the house
 * Record<id, string> pattern); this component only ever hands back canonical or verbatim
 * text through onValueChange. "=" arithmetic is enabled for kind="money" ONLY — the
 * evaluator quantizes to 2dp, which is wrong for shares/factor columns (plan amendment).
 */
export default function AmountInput({
  value,
  onValueChange,
  kind = 'money',
  id,
  className,
  placeholder,
  disabled,
  autoFocus,
  'aria-label': ariaLabel,
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedBy,
}: {
  value: string
  onValueChange: (next: string) => void
  kind?: AmountKind
  id?: string
  className?: string
  placeholder?: string
  disabled?: boolean
  autoFocus?: boolean
  'aria-label'?: string
  /** A form may reject a valid number (for example a negative budget). */
  'aria-invalid'?: boolean
  /** A wrapper's validation sentence (SliderBox's alert) — the field's own description. */
  'aria-describedby'?: string
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [focused, setFocused] = useState(false)
  // What the field held when focus arrived — Escape's restore point.
  const atFocus = useRef(value)
  // The user has edited the box (typed, pasted, dropped) since focus arrived. Until then a value
  // that lands from outside — a late prefill in the autofocused first box — is the box's new
  // starting value (see the layout effect below); after, an outside change is left exactly as is.
  const edited = useRef(false)
  // Armed at focus, disarmed by an already-focused mousedown, spent by the focusing click's
  // mouseup — see onMouseDown/onMouseUp.
  const selectPending = useRef(false)
  const expressions = kind === 'money'

  // Select AFTER the focused re-render swapped echo → raw: selecting inside onFocus would
  // select the echo text, and the swap would then collapse the selection. Layout, not
  // passive: the selection must land in the same frame the raw text appears, or a fast
  // tab-through paints one frame of unselected text and the first keystroke appends
  // instead of replacing. A DOM call, no setState — the effect-body rule has nothing to say.
  useLayoutEffect(() => {
    if (focused) inputRef.current?.select()
  }, [focused])

  // A value from outside while focused and untouched (2026-12-17 account connections review,
  // finding 8): Escape's restore point moves to it — else Escape would put back a figure the page
  // has since replaced — and the whole text is selected again, as on focus, because the value swap
  // collapsed the selection and the first keystroke would append. Escape's own write lands on
  // `atFocus` and so is a no-op here. Layout, for the same one-frame reason as the select above.
  useLayoutEffect(() => {
    if (!focused || edited.current || value === atFocus.current) return
    atFocus.current = value
    inputRef.current?.select()
  }, [focused, value])

  const text = parseable(kind, value)
  const commit = () => {
    const next = canonicalAmount(text, { expressions })
    // isAmount gates the write: garbage stays VERBATIM so the parent's validators can
    // name it; only a real amount (or money expression) is rewritten to canonical.
    if (isAmount(text, { expressions }) && next !== value) onValueChange(next)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // An Enter that CONFIRMS an IME composition belongs to the input method, not to us.
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape') {
      // The first Escape cancels the CELL edit and is consumed, like a spreadsheet's; an
      // Escape on an untouched cell belongs to the container instead — it must reach a
      // parent modal to close it, and must not write back through onValueChange, whose
      // upstream setters mark the draft dirty. Caveat: stopPropagation cannot reach a
      // CAPTURE-phase listener (onKeyDownCapture, or a native capture listener on
      // document) — a modal that wants this courtesy must listen in the bubble phase, or
      // check defaultPrevented.
      if (value === atFocus.current) return
      e.preventDefault()
      e.stopPropagation()
      onValueChange(atFocus.current)
      // Reselect once the restored value has rendered (microtasks run after React's
      // synchronous discrete-event flush).
      queueMicrotask(() => inputRef.current?.select())
      return
    }
    const scope = e.currentTarget.closest<HTMLElement>('[data-entry-scope]')
    if (scope === null) return // ledger rows: native Enter = implicit submit, arrows native
    // EXACTLY Ctrl/Cmd + Enter/S: Ctrl+Shift+S is Edge's Web Capture and Firefox's
    // screenshot, and saving the step out from under either would be a nasty surprise.
    const chord = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey
    if (chord && (e.key === 'Enter' || e.key.toLowerCase() === 's')) {
      e.preventDefault() // Ctrl+S must never reach the browser's save dialog
      scope.querySelector<HTMLElement>('[data-entry-primary]')?.click()
      return
    }
    // Enter's ONLY modifier is Shift (the direction toggle); arrows take none at all —
    // Shift+Arrow selects text and Alt/Ctrl/Meta+Arrow are the platform's word/line jumps,
    // and hijacking either would break editing inside a cell. Ctrl/Cmd+Enter never reaches
    // here (the chord above consumed it), but Alt+Enter would without the guard.
    const chorded = e.ctrlKey || e.metaKey || e.altKey
    const plainArrow = !chorded && !e.shiftKey
    const backward =
      (e.key === 'Enter' && e.shiftKey && !chorded) || (e.key === 'ArrowUp' && plainArrow)
    const forward =
      (e.key === 'Enter' && !e.shiftKey && !chorded) || (e.key === 'ArrowDown' && plainArrow)
    if (!backward && !forward) return
    e.preventDefault() // Enter inside a scope ADVANCES — it must not implicit-submit
    // focus() on a disabled element silently no-ops — skip those cells, don't stall on them.
    const cells = Array.from(scope.querySelectorAll<HTMLElement>('[data-entry-cell]')).filter(
      (cell) => !cell.matches(':disabled'),
    )
    const index = cells.indexOf(e.currentTarget)
    if (index === -1) return
    if (forward && index === cells.length - 1) {
      // Last cell: Enter-Enter finishes the step (focus the primary, next Enter clicks it).
      scope.querySelector<HTMLElement>('[data-entry-primary]')?.focus()
      return
    }
    cells[index + (forward ? 1 : -1)]?.focus() // the move blurs this cell → commit runs
  }

  const parsed = text.trim() === '' || text.trim().startsWith('=') ? null : parseAmount(text)
  const shown = focused || parsed === null ? value : echoOf(kind, parsed.canonical)
  // Blank is judged on the box as typed: a lone "%" is not an empty box.
  const invalid = value.trim() !== '' && !isAmount(text, { expressions })

  return (
    <input
      ref={inputRef}
      id={id}
      data-entry-cell=""
      className={`field-input${className ? ` ${className}` : ''}`}
      inputMode="decimal"
      autoFocus={autoFocus}
      placeholder={placeholder}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      aria-invalid={invalid || ariaInvalid ? true : undefined}
      value={shown}
      onChange={(e) => {
        edited.current = true
        onValueChange(e.target.value)
      }}
      // A paste the page handles itself (the wizard's grid fill) never reaches onChange, yet it is
      // the user's edit of this box: it must not become a new starting value.
      onPaste={() => {
        edited.current = true
      }}
      onFocus={() => {
        atFocus.current = value
        edited.current = false
        selectPending.current = true // re-armed on EVERY focus, so every click-in selects
        setFocused(true)
      }}
      onMouseDown={(e) => {
        // Left button only: a right-click opens the context menu without moving the caret,
        // so it must leave the pending left click's selection alone.
        if (e.button !== 0) return
        // A focusing click's mousedown fires BEFORE focus, so the guard survives it; a click
        // on an ALREADY-focused field disarms here, before its own mouseup places the caret.
        if (document.activeElement === inputRef.current) selectPending.current = false
      }}
      onMouseUp={(e) => {
        // Browsers place the caret on the mouseup that COMPLETES a focusing click, which
        // collapses the selection focus just applied. Swallowing that one mouseup keeps
        // type-to-replace working for mouse users; the NEXT click (field already focused)
        // positions the caret normally — a spreadsheet's click-then-click-to-edit.
        if (e.button === 0 && selectPending.current) {
          e.preventDefault()
          selectPending.current = false
        }
      }}
      onBlur={() => {
        setFocused(false)
        commit()
      }}
      onKeyDown={onKeyDown}
    />
  )
}
