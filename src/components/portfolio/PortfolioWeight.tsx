import { formatPct } from '../../utils/format'

/** The figure is authoritative. Only a weight in [0, 1] fits the visual scale. */
export default function PortfolioWeight({ value, color = 'var(--accent)', target }: { value: string | null; color?: string; target?: number }) {
  const weight = Number(value)
  return (
    <span className="portfolio-weight">
      {formatPct(value, { signed: false })}
      {value?.trim() && weight >= 0 && weight <= 1 && (
        <span className="portfolio-weight-track" aria-hidden="true">
          <span style={{ width: `${weight * 100}%`, backgroundColor: color }} />
          {target !== undefined && target >= 0 && target <= 100 &&
            <i className="weight-target" style={{ left: target + '%' }} />}
        </span>
      )}
    </span>
  )
}
