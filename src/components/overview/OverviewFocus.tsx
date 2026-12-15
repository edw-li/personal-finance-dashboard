import { useId } from 'react'
import type { ReactNode } from 'react'
import { LayoutGrid, PanelsTopLeft } from 'lucide-react'
import { usePhoneLayout } from '../shell/usePhoneLayout'
import Segmented from '../shell/Segmented'
import type { OverviewView } from './customizeReflow'

export type OverviewChart = Exclude<OverviewView, 'ytd'>

const labels = {
  net_worth: 'Net worth',
  performance: 'Portfolio',
  spending: 'Spending',
  money_flow: 'Money flow',
}

/** Only the active chart mounts here. The other charts can be shown below in their
 * saved order, without duplicate chart instances, keyboard stops or export controls. */
export default function OverviewFocus({
  charts, active, onSelect, showAll, onToggle, flowFailed, children,
}: {
  charts: OverviewChart[]
  active: OverviewChart
  onSelect: (chart: OverviewChart) => void
  showAll: boolean
  onToggle: () => void
  flowFailed: boolean
  children: ReactNode
}) {
  const id = useId()
  const phone = usePhoneLayout()
  const switchable = charts.length > 1
  const Icon = showAll ? PanelsTopLeft : LayoutGrid
  return (
    <div className="overview-wealth-column">
      {switchable && (
        <div className="overview-chart-picker">
          {phone ? (
            <select className="field-input overview-chart-select" aria-label="Overview chart" aria-controls={id}
              value={active} onChange={event => onSelect(event.target.value as OverviewChart)}>
              {charts.map(value => <option key={value} value={value}>
                {labels[value]}{value === 'money_flow' && flowFailed ? ' (unavailable)' : ''}
              </option>)}
            </select>
          ) : <Segmented
            variant="tabs"
            ariaLabel="Overview chart"
            value={active}
            options={charts.map(value => ({
              value, label: labels[value],
              badge: value === 'money_flow' && flowFailed
                ? <span role="img" aria-label="Unavailable" title="Couldn’t load the money flow">!</span>
                : undefined,
            }))}
            panelIds={Object.fromEntries(charts.map(chart => [chart, id]))}
            onChange={onSelect}
          />}
          <button type="button" className="overview-show-all" onClick={onToggle} aria-expanded={showAll}>
            <Icon size={15} aria-hidden="true" />
            {showAll ? 'Focus one' : 'Show all'}
          </button>
        </div>
      )}
      <div
        id={id}
        className="overview-focus"
        role={switchable ? phone ? 'region' : 'tabpanel' : undefined}
        aria-label={switchable ? labels[active] : undefined}
      >
        {children}
      </div>
    </div>
  )
}

export function ChartFacts({ label, facts }: {
  label: string
  facts: [string, string][]
}) {
  return (
    <dl className="overview-chart-facts" aria-label={label}>
      {facts.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}
