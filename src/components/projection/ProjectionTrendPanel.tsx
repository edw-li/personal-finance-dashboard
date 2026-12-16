import { useEffect, useMemo, useState } from 'react'
import { describeError } from '../../api/client'
import { fetchTimeseries } from '../../api/netWorth'
import { getSnapshot, setSnapshot } from '../../api/snapshotCache'
import type { NetWorthTimeseries } from '../../types/api'
import ChartCard from '../ChartCard'
import { SELECTION_UNITS } from '../../charts/selectionUnits'
import Segmented from '../shell/Segmented'
import { addMonths } from '../../utils/months'
import { formatCurrency, formatMonth } from '../../utils/format'
import { fitPolyTrend } from './polyTrend'
import { netWorthProjectionCsv, netWorthProjectionOption, trendDifference } from './projectionChartOptions'

const SPANS = [1, 5, 10, 40] as const

/** Mounted only after opening Historical trend. History never gates the planning model. */
export default function ProjectionTrendPanel({ startMonth, onPlan }: { startMonth: string; onPlan: () => void }) {
  const [history, setHistory] = useState<NetWorthTimeseries | null>(() => getSnapshot<NetWorthTimeseries>('projection:history') ?? null)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const [years, setYears] = useState<number>(10)
  const [width, setWidth] = useState(0)
  const [legend, setLegend] = useState<Record<string, boolean>>({})
  useEffect(() => {
    let cancelled = false
    void fetchTimeseries().then((value) => {
      if (cancelled) return
      setSnapshot('projection:history', value)
      setHistory(value); setError(null)
    }).catch((err) => { if (!cancelled) setError(describeError(err, 'the net-worth history')) })
    return () => { cancelled = true }
  }, [retry])
  const fit = useMemo(() => history ? fitPolyTrend(history.months, history.net_worth) : null, [history])
  const option = useMemo(() => history ? netWorthProjectionOption(history, fit, startMonth, years, { selected: legend, width }) : null, [history, fit, startMonth, years, legend, width])
  const lastIndex = (history?.months.length ?? 0) - 1
  const last = history?.months[lastIndex]
  const recorded = Number(history?.net_worth[lastIndex])
  const fitted = last ? fit?.valueAt(last) : undefined
  const difference = trendDifference(recorded, fitted)
  const extended = fit && last && last < addMonths(startMonth, years * 12)
  const hidden = history?.net_worth.filter(v => Number(v) <= 0).length ?? 0
  return <ChartCard inlineTools scrollLegend title="Net worth trend — a curve fitted to your recorded history"
    // The units the footer used to repeat ("Nominal dollars · Log scale") are named in this hint's first sentence.
    hint="A quadratic least-squares fit uses all recorded snapshots in nominal dollars, drawn on a log scale. Equal steps on the log scale represent equal multiples. The span controls only the extension, independently of your planning horizon."
    lede={fit ? `The curve uses recorded balances only. ${extended ? 'The dashed extension through ' + formatMonth(addMonths(startMonth, years * 12)) + ' is not a forecast.' : 'The selected horizon ends within recorded history.'}` : undefined}
    ariaLabel={fit && !extended ? 'Net worth history and fitted trend, on a log scale' : fit === null ? 'Net worth history as dots, on a log scale' : `Net worth history with a fitted trend extended ${years} years forward, on a log scale`}
    // A span redraws the fit over a different stretch of time: the old stretch dissolves into the new.
    view={String(years)}
    onWidth={setWidth} option={option} error={error} busy={history === null && error === null}
    empty="Not enough monthly snapshots to chart yet." exportName="net-worth-trend" selectionUnit={SELECTION_UNITS.netWorthProjection}
    csv={history ? () => netWorthProjectionCsv(history, fit, startMonth, years) : undefined} height={430} zoomable
    onLegendChange={setLegend}
    actions={error ? <button className="button" onClick={() => setRetry((value) => value + 1)}>Retry history</button> : undefined}
    controls={<Segmented variant="toggle" size="sm" ariaLabel="Trend span" options={SPANS.map((value) => ({ value: String(value), label: `${value}Y` }))}
      value={String(years)} onChange={(value) => setYears(Number(value))} />}
    footer={<div className="trend-notes">
      {last && difference !== null && (
        <div className="trend-reading">
          <b>{formatMonth(last)} · Last record{history?.provisional?.[lastIndex] ? ' (provisional)' : ''}</b>
          <span>Recorded <b>{formatCurrency(recorded)}</b></span>
          <span>Fitted <b>{formatCurrency(fitted)}</b></span>
          <span>Recorded − fitted <b>{difference}</b></span>
        </div>
      )}
      {history && !fit && <span>The polynomial trendline needs at least three snapshots — showing the history alone.</span>}
      {hidden > 0 && <strong role="status">{hidden} recorded {hidden === 1 ? 'value' : 'values'} at or below $0 cannot appear on the log axis. See Table for all values.</strong>}
      <button type="button" className="button" onClick={onPlan}>Planning workspace →</button>
    </div>} />
}
