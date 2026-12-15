import { useSyncExternalStore } from 'react'

const query = '(max-width: 640px)'
const matches = () => window.matchMedia?.(query)?.matches === true

function subscribe(change: () => void) {
  const media = window.matchMedia?.(query)
  media?.addEventListener?.('change', change)
  return () => media?.removeEventListener?.('change', change)
}

/** Only for controls whose semantics change on phones. Pure layout stays in CSS. */
export function usePhoneLayout() {
  return useSyncExternalStore(subscribe, matches)
}
