import { createContext, useContext } from 'react'

/** The provider's hidden holder under <body> (2026-12-09 dialog surfaces spec §3.2): where a closed
 *  `keepMounted` <Dialog> parks its content, so a form stays in the document — its ids resolve and
 *  `closest('[hidden]')` finds the holder — and never unmounts. Null outside a provider. */
export const DialogHolderContext = createContext<HTMLElement | null>(null)

export function useDialogHolder(): HTMLElement | null {
  return useContext(DialogHolderContext)
}
