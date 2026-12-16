import { useMemo, useState } from 'react'
import ChartCard from '../ChartCard'
import Segmented from '../shell/Segmented'
import { useChartLink } from '../useChartLink'
import { SELECTION_UNITS } from '../../charts/selectionUnits'
import type { CreditCardOut } from '../../types/api'
import { formatCurrency, formatDate, formatMonth } from '../../utils/format'
import { creditLineChartOption, creditLineCsv, limitMonths, monthOf } from './creditLineChartOptions'

function signed(n: number) {
  return (n > 0 ? '+' : '') + formatCurrency(n)
}

export interface CreditLineView {
  mode: 'cards' | 'total' | 'selected'
  ids: number[] | null
  month: string
  event: number
}

export default function CreditLines({ cards, ranks, end, initial, onCard }: {
  cards: CreditCardOut[]
  ranks: number[]
  end: string
  initial?: CreditLineView
  onCard: (slug: string, view: CreditLineView) => void
}) {
  const [mode, setMode] = useState<CreditLineView['mode']>(initial?.mode ?? 'cards')
  const [ids, setIds] = useState<number[] | null>(initial?.ids ?? null)
  const [month, setMonth] = useState<string | null>(initial?.month ?? null)
  const [legend, setLegend] = useState<Record<string, boolean>>({})
  const [zoom, setZoom] = useState<{ startValue: number; endValue: number }>()
  const list = useMemo(() => cards.filter(c => c.limit_events.some(e => monthOf(e.effective_date) <= end))
    .map(c => ({
      id: c.id, slug: c.slug, opened: c.opened_on,
      name: cards.some(o => o.id !== c.id && o.name === c.name) || c.name === 'Total line' ? `${c.name} · ${c.slug}` : c.name,
      events: [...c.limit_events].sort((a,b) => a.effective_date.localeCompare(b.effective_date) || a.id - b.id),
    })), [cards, end])
  const selectedIds = useMemo(() => ids ?? list.slice(0, 2).map(c => c.id), [list, ids])
  const shown = useMemo(() => mode === 'selected' ? list.filter(c => selectedIds.includes(c.id)) : list, [mode, selectedIds, list])
  const months = useMemo(() => limitMonths(shown, end), [shown, end])
  const events = useMemo(() => shown.flatMap((card, seriesIndex) => card.events.map((e, i) => ({
    ...e, card, seriesIndex, previous: card.events[i - 1]?.limit_amount ?? null,
  }))).filter(e => monthOf(e.effective_date) <= end)
    .sort((a,b) => b.effective_date.localeCompare(a.effective_date) || b.id - a.id), [shown, end])
  const first = Math.min(zoom?.startValue ?? 0, months.length - 1)
  const last = Math.min(zoom?.endValue ?? months.length - 1, months.length - 1)
  const inRange = (m: string) => months[first] <= m && m <= months[last]
  const eventMonths = new Set(events.map(e => monthOf(e.effective_date)))
  const inspected = month && inRange(month) ? month :
    (Array.from(eventMonths).find(inRange) ?? months[last] ?? '')
  const table = useMemo(() => creditLineCsv(shown, months), [shown, months])
  const option = useMemo(() => months.length ? creditLineChartOption(shown, months, {
    includeTotal: mode === 'total' || shown.length > 1, onlyTotal: mode === 'total',
    selected: legend, rankIds: ranks, inspectMonth: inspected,
  }) : null, [shown, months, mode, ranks, inspected, legend])
  const link = useChartLink<number>(option)
  const visible = events.filter(e => monthOf(e.effective_date) === inspected)
  const total = (i: number) => Number(table.rows[i]?.[shown.length + 1])
  const reset = () => { setZoom(undefined); setMonth(null); setLegend({}) }
  return <ChartCard inlineTools scrollLegend title="Credit line history"
    hint="Limits use each month’s last event. Totals cover active cards in this view with recorded limits. Hiding a line changes visibility only."
    ariaLabel={mode === 'total' ? 'Total credit limit over time' : 'Step chart of credit limits over time per card, with the total'}
    // Total, per card and the picked cards are different sets of lines on one time axis.
    view={mode}
    option={option} exportName="credit-lines" selectionUnit={SELECTION_UNITS.creditLine}
    empty={mode === 'selected' && list.length ? 'Select a card to inspect its history.' : "No limit history yet — open a card's details and add its opening credit line."}
    csv={() => table} height={300} zoomable
    zoomWindow={zoom} onDataZoom={setZoom}
    selectionScopeKey={`${mode}:${shown.map(c => c.id).join(',')}`}
    onLegendChange={setLegend} instanceRef={link.instanceRef}
    // The legend row reads the lines; at rest the latest month, or the month the reader picked.
    readout={{ rest: month && months.includes(inspected) ? months.indexOf(inspected) : null }}
    onClick={({ dataIndex }) => { if (dataIndex !== undefined && months[dataIndex]) setMonth(months[dataIndex]) }}
    onHover={({ seriesIndex }) => link.fromChart(mode === 'total' || seriesIndex === undefined ? undefined : shown[seriesIndex]?.id)}
    onHoverEnd={link.clearChart}
    controls={<>
      <Segmented variant="toggle" size="sm" ariaLabel="Credit line view" value={mode} onChange={v => { setMode(v); reset() }}
        options={[{ value: 'total', label: 'Total' }, { value: 'cards', label: 'By card' }, { value: 'selected', label: 'Selected cards' }]} />
      {mode === 'selected' && <div className="line-picks">{list.map(c => <button type="button" className="chip" key={c.id}
        aria-pressed={selectedIds.includes(c.id)} onClick={() => {
          setIds(selectedIds.includes(c.id) ? selectedIds.filter(id => id !== c.id) : [...selectedIds, c.id])
          reset()
        }}>{selectedIds.includes(c.id) && '✓ '}{c.name}</button>)}</div>}
    </>}
    lede={months.length ? <>{mode === 'selected' ? 'Selected' : 'Active'} cards · {formatMonth(months[first])} → {formatMonth(months[last])}
      {' · '}<b>{formatCurrency(total(last))}</b>{first !== last && ` (${signed(total(last) - total(first))})`}</> : undefined}
    footer={inspected ? <div className="limit-events">
      <div className="limit-heading"><strong>Limit events</strong>
        <select className="field-input" value={inspected} aria-label="Inspect credit limits for month" onChange={e => {
          if (!inRange(e.target.value)) setZoom(undefined)
          setMonth(e.target.value)
        }}>
          {[...months].reverse().map(m => <option key={m} value={m}>{formatMonth(m)}{eventMonths.has(m) ? ' · Events' : ''}</option>)}
        </select>
      </div>
      <div aria-live="polite">
        {visible.length === 0 && <p className="drill-hint">No limit events in {formatMonth(inspected)}.</p>}
        {visible.map(e => <div key={e.id} className="limit-row"
          {...link.row(e.card.id, { seriesIndex: mode === 'total' ? 0 : e.seriesIndex, dataIndex: months.indexOf(inspected) })}>
          <button type="button" id={`line-event-${e.id}`} className="row-toggle"
            onClick={() => onCard(e.card.slug, { mode, ids, month: inspected, event: e.id })}>{e.card.name}</button>
          <span>{formatDate(e.effective_date)}</span>
          <span className="num">{e.previous !== null && `${formatCurrency(e.previous)} → `}{formatCurrency(e.limit_amount)}</span>
          <strong>{e.previous !== null ? signed(Number(e.limit_amount) - Number(e.previous)) :
            e.card.opened === e.effective_date ? 'Opening limit' : 'First recorded limit'}</strong>
        </div>)}
      </div>
    </div> : undefined}
  />
}
