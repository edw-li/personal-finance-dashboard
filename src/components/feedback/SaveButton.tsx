import { useEffect, useState } from 'react'
import type { ButtonHTMLAttributes, Ref } from 'react'
import { MOTION_MS } from '../../theme/motion'
import BusyButton from './BusyButton'
import type { BusyButtonProps } from './BusyButton'
import type { SaveState } from './useSaveState'

export type SaveButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & Pick<BusyButtonProps, 'successLabel'> & {
  state: SaveState
  /** A form that stays open after its save (2026-12-09 dialog polish spec §6.2 — Vest exceptions, the budget
   *  editor): the button itself says the save landed, BusyButton's success look for MOTION_MS.beat once its
   *  state goes saving → saved, then its resting look again. A form whose dialog closes on the save needs none:
   *  the dialog's exit copy says it there (dialog/successBeat.ts). */
  beat?: boolean
  /** React 19 ref-as-prop, passed through to the BusyButton. */
  ref?: Ref<HTMLButtonElement>
}

/**
 * A form's primary Save (2026-09-25 polish spec D3; contract C3): a BusyButton that is busy while its
 * state saves, and quiet — aria-disabled, titled "No changes to save" — while there is nothing to save:
 * the form is clean, or was just saved and not touched since. A caller's own aria-disabled (an invalid
 * form) still stands while there is something to save.
 */
export function SaveButton({ state, title, beat = false, ...rest }: SaveButtonProps) {
  // The save that just landed, seen in the render that brings it (React's adjust-state-while-rendering idiom),
  // so the success look arrives in the very commit the spinner leaves. Any other change ends it: a form typed
  // into during the beat has something to save again.
  const [seen, setSeen] = useState(state.status)
  const [success, setSuccess] = useState(false)
  if (seen !== state.status) {
    setSeen(state.status)
    const landed = beat && seen === 'saving' && state.status === 'saved'
    if (landed !== success) setSuccess(landed)
  }
  // The beat's hold: the state's own `saved` lasts 2.5s; the button returns to rest well before.
  useEffect(() => {
    if (!success) return
    const timer = window.setTimeout(() => setSuccess(false), MOTION_MS.beat)
    return () => window.clearTimeout(timer)
  }, [success])
  const nothingToSave = state.status === 'clean' || state.status === 'saved'
  return (
    <BusyButton
      {...rest}
      busy={state.status === 'saving'}
      success={success}
      aria-disabled={nothingToSave ? true : rest['aria-disabled']}
      title={nothingToSave ? 'No changes to save' : title}
    />
  )
}
