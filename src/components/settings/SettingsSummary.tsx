import { createContext, useContext, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import type { RefreshStatus } from '../../types/api'
import { formatDateTime } from '../../utils/format'

// Each card owns its request and publishes a short, linked summary. Refreshes and failures
// therefore reach the header in the same render without another set of status requests.
const SummaryTarget = createContext<{ container: HTMLDivElement | null; activeId?: string } | null>(null)

export function SettingsSummary({ children, label, activeId }: { children: ReactNode; label: string; activeId?: string }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null)
  return <SummaryTarget.Provider value={{ container: target, activeId }}>
    <div ref={setTarget} className="settings-overview span-12" role="group" aria-label={label} />
    {children}
  </SummaryTarget.Provider>
}

interface StatusProps {
  target: string
  title: string
  value: string
  detail?: string
  action: string
  attention?: boolean
}

export function SettingStatus({ target, title, value, detail, action, attention }: StatusProps) {
  const summary = useContext(SummaryTarget)
  if (!summary?.container) return null
  const active = summary.activeId && target.endsWith(`#${summary.activeId}`)
  return createPortal(
    <Link to={target} className="setting-status" preventScrollReset aria-current={active ? 'location' : undefined}>
      <span className="eyebrow">{title}</span>
      <strong className={attention ? 'needs-attention' : undefined}>{value}</strong>
      {detail && <span className="settings-note">{detail}</span>}
      <span className="setting-next">{action} →</span>
    </Link>, summary.container)
}

export function RefreshSummary({ prices, failed, refreshing = false, data = false }: {
  prices?: RefreshStatus
  failed: boolean
  refreshing?: boolean
  data?: boolean
}) {
  const last = prices?.last
  const errors = Object.keys(last?.failed ?? {}).length
  const value = refreshing ? 'Refreshing…' : failed ? 'Status unavailable' : !prices ? 'Loading…'
    : !last ? 'No run recorded' : errors > 0 ? last.updated > 0 ? 'Partial refresh' : 'Refresh failed'
    : last.updated > 0 ? 'Completed' : 'No updates'
  return <SettingStatus target={data ? '?section=data#system' : '?section=integrations#price-refresh'}
    title="Price refresh" value={value} attention={failed || errors > 0}
    detail={!failed && last ? formatDateTime(last.at) + ' · ' + last.updated + ' updated' + (errors ? ' · ' + errors + ' failed' : '') : undefined}
    action={data ? 'System details' : errors || failed ? 'Review refresh' : 'Manage schedule'} />
}
