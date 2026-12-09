import { createContext, useContext } from 'react'

/** True inside a dialog's body (2026-12-09 dialog surfaces spec §3.1): a ChartCard there shows its
 *  selection inline instead of stacking a second dialog. The provider supplies it around a dialog's
 *  content; everywhere else it is false. */
export const InDialogContext = createContext(false)

export function useInDialog(): boolean {
  return useContext(InDialogContext)
}
