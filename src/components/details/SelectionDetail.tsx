import type { ChartSelection, SelectionFlow, SelectionValue } from '../../types/metrics'
import { formatMetricScope, formatSelectionValue } from '../../utils/metricReceipt'
import Disclosure from '../Disclosure'
import { useDetailPanel } from './DetailPanelProvider'
import { explainSelection } from './explainSelection'
import MetricInspector, { ApplicationSourceLink } from './MetricInspector'
import './explain.css'

/** A share at one decimal. The percent is first settled at four decimals — a pie's share is
 *  echarts' own seat (k / 100 percent, carried as a fraction), and multiplying the fraction back
 *  can land a hair under the seat and print the tenth below its tooltip's. */
function formatShare(share: number): string {
  return `${(Math.round(share * 1e6) / 1e4).toFixed(1)}%`
}

function FlowTable({ name, total, share, rows, unit }: { name: string; total: string; share: string; rows: { label: string; flow: SelectionFlow }[]; unit: Pick<SelectionValue, 'unit' | 'precision'> }) {
  return <table className="explain-flow-table" aria-label={name}>
    <thead><tr><th scope="col">{name}</th><th scope="col" className="num">{total}</th><th scope="col" className="num">{share}</th></tr></thead>
    <tbody>
      {rows.map(({ label, flow }, index) => <tr key={`${label}-${index}`}>
        <th scope="row">{label}</th>
        <td className="num">{formatSelectionValue({ value: flow.value, ...unit })}</td>
        <td className="num">{flow.share === null ? '—' : formatShare(flow.share)}</td>
      </tr>)}
    </tbody>
  </table>
}

// The explain layout (2026-12-09 dialog surfaces spec §3.4). The dialog's header already names the
// selection (ChartCard passes title = selection.label, subtitle = chart title — 2026-09-13 spec §4),
// so the body starts with the figure: the clicked series' value (or, where the selection names no
// series, its first), large, as the tooltip prints it, its label under it, and its share of a whole —
// a polite live region that names its element first for the ear (review P2-1), so a ‹ › step is
// announced with what it landed on. Then what the element is (About), the rest of the values with
// Scope as the receipt list, a sankey's flows, the notes, the calculation and the actions — each part
// only when it has something to say. A value without a unit is no figure: a table row's label cell
// leads it, so a row keeps the receipt list.
export default function SelectionDetail({ selection, chartTitle, onClear, onOpenSource }: { selection: ChartSelection; chartTitle: string; onClear?: () => void; onOpenSource?: () => void }) {
  const panel = useDetailPanel()
  const explain = selection.explain
  const series = selection.kind === 'point' ? selection.series : undefined
  const lead = (series ? selection.values.find((value) => value.label === series) : undefined) ?? selection.values[0]
  const figure = lead?.unit !== undefined ? lead : undefined
  const listed = figure ? selection.values.filter((value) => value !== figure) : selection.values
  const unit = { unit: lead?.unit, precision: lead?.precision }
  const flows = explain?.flows
  const link = selection.kind === 'flow' && selection.targetId !== undefined
  const notes = explain?.notes ?? []
  return <article className="selection-detail explain" aria-label={`${selection.label} selected values`}>
    {(figure || explain?.share) && <div className="explain-figure" aria-live="polite" aria-atomic="true">
      <span className="visually-hidden">{selection.label}: </span>
      {figure && <>
        <p className="explain-figure-value">{formatSelectionValue(figure)}</p>
        <p className="explain-figure-label">{figure.label}</p>
      </>}
      {explain?.share && <p className="explain-share"><strong>{formatShare(explain.share.value)}</strong> of {explain.share.of}</p>}
    </div>}
    {explain?.about && <>
      {explain.aboutScope === 'chart' && <h3 className="explain-heading">About this chart</h3>}
      <p className="explain-about">{explain.about}</p>
    </>}
    {(selection.scope !== undefined || listed.length > 0) && <dl className="metric-receipt-list">
      {selection.scope !== undefined && <div><dt>Scope</dt><dd>{formatMetricScope(selection.scope)}</dd></div>}
      {listed.map((value, index) => <div key={`${value.label}-${index}`}>
        <dt>{value.label}</dt><dd>{formatSelectionValue(value)}</dd>
      </div>)}
    </dl>}
    {flows && link && <FlowTable name="Connects" total="Total" share="This flow" unit={unit} rows={[
      ...flows.incoming.map((flow) => ({ label: `From ${flow.label}`, flow })),
      ...flows.outgoing.map((flow) => ({ label: `To ${flow.label}`, flow })),
    ]} />}
    {flows && !link && flows.incoming.length > 0 && <FlowTable name="Comes from" total="Amount" share="Share" unit={unit} rows={flows.incoming.map((flow) => ({ label: flow.label, flow }))} />}
    {flows && !link && flows.outgoing.length > 0 && <FlowTable name="Goes to" total="Amount" share="Share" unit={unit} rows={flows.outgoing.map((flow) => ({ label: flow.label, flow }))} />}
    {notes.length > 0 && <section className="explain-notes" aria-label="Notes">
      <h3 className="explain-heading">Notes</h3>
      <ul>{notes.map((note, index) => <li key={index}>{note}</li>)}</ul>
    </section>}
    {selection.evidence?.map((evidence) => <Disclosure key={evidence.id} summary={`${evidence.label}: calculation`}><MetricInspector evidence={evidence} /></Disclosure>)}
    <div className="selection-detail-actions">
      {selection.source && <ApplicationSourceLink href={selection.source.href} onClick={() => { panel?.close(); onOpenSource?.() }}>{selection.source.label}</ApplicationSourceLink>}
      <button type="button" className="button" onClick={() => explainSelection(selection, chartTitle)}>Explain selection</button>
      {onClear && <button type="button" className="button" onClick={onClear}>Clear selection</button>}
    </div>
  </article>
}
