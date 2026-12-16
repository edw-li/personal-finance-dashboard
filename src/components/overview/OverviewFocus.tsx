import { useId, useLayoutEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { LayoutGrid, PanelsTopLeft } from 'lucide-react'
import { EASE_OUT, MOTION_MS } from '../../theme/motion'
import { prefersReducedMotion } from '../useReducedMotion'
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
  // The chart under the switcher used to be replaced in one frame, title and plot together, while
  // the switcher's highlight was still sliding. These are different charts, not two views of one,
  // so they change the way the page's own tab panels do (LocalSectionPanel): the new one arrives
  // over the cross-fade beat from the side of the tab that was chosen, 12px from the right when
  // that tab stands right of the one before it and from the left otherwise. A LAYOUT effect, so
  // the first frame the new chart is on screen is already the fade's first frame; the chart the
  // page arrived on does not fade (the page body's entrance covers it).
  const focusRef = useRef<HTMLDivElement>(null)
  const shownRef = useRef(active)
  useLayoutEffect(() => {
    const from = shownRef.current
    shownRef.current = active
    const el = focusRef.current
    if (from === active || el === null || prefersReducedMotion() || typeof el.animate !== 'function') return
    const side = charts.indexOf(active) > charts.indexOf(from) ? '12px 0' : '-12px 0'
    el.animate(
      [{ opacity: 0, translate: side }, { opacity: 1, translate: 'none' }],
      { duration: MOTION_MS.xfade, easing: EASE_OUT, fill: 'backwards' },
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on `active` alone: `charts` is a new array on every render, and only a change of chart fades
  }, [active])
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
        ref={focusRef}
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
