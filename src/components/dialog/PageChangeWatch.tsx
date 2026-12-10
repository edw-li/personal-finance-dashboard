import { useLayoutEffect, useRef } from 'react'
import { useInRouterContext, useLocation } from 'react-router-dom'

/**
 * Calls `onPageChange` when the router's page changes — a push, a replace or a pop to another pathname — after the
 * first it renders on (2026-12-09 dialog polish spec §6.1, D38: a navigation ends the success beat). A search or hash
 * change on the same page is no page change: a landing that steps the calendar's month leaves the beat alone.
 * Renders nothing; outside a router (a test rendering the provider bare) it watches nothing.
 */
export default function PageChangeWatch({ onPageChange }: { onPageChange: () => void }) {
  return useInRouterContext() ? <Watch onPageChange={onPageChange} /> : null
}

function Watch({ onPageChange }: { onPageChange: () => void }) {
  const { pathname } = useLocation()
  const last = useRef(pathname)
  useLayoutEffect(() => {
    if (pathname === last.current) return
    last.current = pathname
    onPageChange()
  }, [pathname, onPageChange])
  return null
}
