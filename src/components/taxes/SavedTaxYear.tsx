import { lightFromDark } from '../../charts/recolor'
import PreviewAmount from '../../sandbox/PreviewAmount'
import type { TaxSummaryOut } from '../../types/api'
import { formatCurrency, formatPct } from '../../utils/format'
import { useTheme } from '../shell/ThemeProvider'
import { TAX_COLORS, TAX_LABELS } from './taxChartOptions'

// Same order and colors as Summary. Preserve absent NIIT and negative credits in
// the list. A composition bar cannot represent a credit, so omit it in that case.
export default function SavedTaxYear({ year, summary }: { year: number; summary: TaxSummaryOut }) {
  const { resolved } = useTheme()
  const lines = [
    summary.federal, summary.state, summary.medicare, summary.social_security,
    summary.disability, summary.capital_gains, summary.niit,
  ].map((line, index) => {
    const color = TAX_COLORS[index]
    return {
      label: TAX_LABELS[index],
      amount: line?.tax ?? null,
      color: resolved === 'light' ? lightFromDark.get(color) ?? color : color,
    }
  })
  const { total_tax, take_home, effective_rate } = summary.totals
  return (
    <section className="whatif-baseline">
      <div className="sandbox-summary-head">
        <h2 className="eyebrow">Saved {year} return</h2>
        <span className="drill-hint">Before changes</span>
      </div>
      <div className="sandbox-readout">
        <div>Total tax<PreviewAmount value={total_tax} /></div>
        <div>Take-home<PreviewAmount value={take_home} /></div>
        <div>Effective rate<strong className="sandbox-amount">{formatPct(effective_rate, { signed: false })}</strong></div>
      </div>
      <h3>Tax by jurisdiction</h3>
      {Number(total_tax) > 0 && lines.every(line => Number(line.amount) >= 0) && (
        <div className="whatif-composition" aria-hidden="true">
          {lines.map(({ label, amount, color }) => Number(amount) > 0 && (
            <span key={label} style={{ flex: Number(amount), background: color }} />
          ))}
        </div>
      )}
      <dl>
        {lines.map(({ label, amount, color }) => (
          <div key={label}>
            <dt><i style={{ background: color }} />{label}</dt>
            <dd>{formatCurrency(amount)}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
