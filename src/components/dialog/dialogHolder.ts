import { createContext, useContext } from 'react'

/** The provider's hidden holder under <body> (2026-12-09 dialog surfaces spec §3.2): where a closed
 *  `keepMounted` <Dialog> parks its content, so a form stays in the document — its ids resolve and
 *  `closest('[hidden]')` finds the holder — and never unmounts. Null outside a provider. */
export const DialogHolderContext = createContext<HTMLElement | null>(null)

export function useDialogHolder(): HTMLElement | null {
  return useContext(DialogHolderContext)
}

/** Copy the dialog on screen for its exit fade, NOW (the provider's armExitCopy): a <Dialog> its page
 *  is closing asks before that commit changes the DOM, which hides or unmounts the content ahead of the
 *  entry's close (review I-1). Null outside a provider. */
export const DialogExitContext = createContext<(() => void) | null>(null)

export function useDialogExit(): (() => void) | null {
  return useContext(DialogExitContext)
}
