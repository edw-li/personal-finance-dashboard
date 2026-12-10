import { useLayoutEffect } from 'react'
import { useInRouterContext, useLocation } from 'react-router-dom'

/**
 * The dialog history's eyes on the router (2026-12-09 dialog polish spec §4.3 step 7): after every
 * location the router commits, `onLocation` hears the rendered location's key, and reads the current
 * history entry itself. A child of the provider, so the provider never re-renders on navigation — this
 * does. The provider renders it only when the app opts in (backClosesDialogs). Outside a router it renders
 * nothing, and the dialog history stays off.
 */
export default function DialogHistoryTracker({ onLocation }: { onLocation: (routerKey: string) => void }) {
  return useInRouterContext() ? <LocationNote onLocation={onLocation} /> : null
}

function LocationNote({ onLocation }: { onLocation: (routerKey: string) => void }) {
  const location = useLocation()
  useLayoutEffect(() => {
    onLocation(location.key)
  }, [onLocation, location])
  return null
}
