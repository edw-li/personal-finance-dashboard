import { createContext, useContext } from 'react'
import type { DialogSnapshot } from './snapshot'

/** The provider's hidden holder under <body> (2026-12-09 dialog surfaces spec §3.2): where a closed
 *  `keepMounted` <Dialog> parks its content, so a form stays in the document — its ids resolve and
 *  `closest('[hidden]')` finds the holder — and never unmounts. Null outside a provider. */
export const DialogHolderContext = createContext<HTMLElement | null>(null)

export function useDialogHolder(): HTMLElement | null {
  return useContext(DialogHolderContext)
}

/** What a <Dialog> its page is closing says about the close (2026-12-09 dialog polish spec §6.1). */
export interface DialogExitOptions {
  /** The page closed it in the commit right after one where it was busy: its save resolved, and the exit
   *  copy plays the success beat before it fades. */
  beat?: boolean
  /** With `beat`: the dialog as its save began — the form as the reader submitted it (ExitCopy's copy). The beat
   *  plays on this, not on the closing commit's copy: a page may empty or reseed its form while the save runs
   *  (an add that resets for the next entry before its list reloads), and "Saved" belongs over what was saved. */
  submitted?: DialogSnapshot | null
}

/** Copy the dialog on screen for its exit fade, NOW (the provider's armExitCopy): a <Dialog> its page
 *  is closing asks before that commit changes the DOM, which hides or unmounts the content ahead of the
 *  entry's close (review I-1). Null outside a provider. */
export const DialogExitContext = createContext<((options?: DialogExitOptions) => void) | null>(null)

export function useDialogExit(): ((options?: DialogExitOptions) => void) | null {
  return useContext(DialogExitContext)
}
