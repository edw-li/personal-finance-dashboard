import { useEffect, useState, type MouseEvent } from 'react'
import { MOTION_MS } from '../../theme/motion'

interface Mode {
  scope: string
  bulk?: boolean
  open?: string
  folding?: string
  dirty?: boolean
  blocked?: boolean
}

/** A row edit is staged until Apply. A pasted grid still uses the wizard's live draft. */
export function useEntryMode(scope: string, connected: boolean) {
  const [state, set] = useState<Mode>({ scope })
  // Remounting the same month after a reload must also forget any staged edit.
  if (state.scope !== scope) set({ scope })
  const current: Mode = state.scope === scope ? state : { scope }
  const bulk = current.bulk ?? !connected
  const folding = current.folding
  useEffect(() => {
    if (!folding) return
    const timeout = setTimeout(() => set(prev => prev.folding === folding ? { ...prev, folding: undefined } : prev), MOTION_MS.glide)
    return () => clearTimeout(timeout)
  }, [folding])
  const close = () => {
    const key = current.open
    if (key) document.getElementById(key + '-edit')?.focus({ preventScroll: true })
    set({ scope, bulk, folding: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? undefined : key })
  }
  const open = (key: string) => {
    if (key === current.open) close()
    else set({ scope, bulk: false, open: key, folding: current.open })
  }
  const protectEdit = (e: MouseEvent<HTMLElement>) => {
    const target = e.target
    if (!current.open || !current.dirty || !(target instanceof Element) || target.closest('.monthly-override')
        || !target.closest('button, a, label, input, select')) return
    e.preventDefault()
    e.stopPropagation()
    set({ ...current, blocked: true })
    document.querySelector<HTMLInputElement>('.monthly-override:not([inert]) input')?.focus()
  }
  return {
    bulk, open, close, protectEdit,
    toggle: () => set({ scope, bulk: !bulk }),
    // If the proposal arrives late, never move a grid the reader is already editing.
    keepGrid: () => { if (bulk && current.bulk !== true) set({ scope, bulk: true }) },
    trigger: (key: string) => ({
      id: key + '-edit', 'aria-expanded': current.open === key, onClick: () => open(key),
    }),
    drawer: (key: string) => current.open !== key && folding !== key ? null : {
      folding: current.open !== key, blocked: current.blocked === true,
      close,
      dirty: () => set(prev => prev.open === key ? { ...prev, dirty: true, blocked: false } : prev),
    },
  }
}
export type Drawer = NonNullable<ReturnType<ReturnType<typeof useEntryMode>['drawer']>>
