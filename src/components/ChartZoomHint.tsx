import './panels.css'

/**
 * The inside-zoom charts have no visible affordance — the slider flavour is deliberately
 * unregistered (charts/echarts.ts) — so every card that registers one wears this caption
 * (2026-08-25 spec §2f). One component: the gesture must never be worded two ways.
 *
 * It lies over the plot's corner instead of taking a row of its own (2026-12-15 calmer chart
 * cards): a mouse reader sees it while the plot is hovered or the card holds keyboard focus; a
 * touch reader, who has no hover, sees the short pinch line until their first zoom on this chart,
 * which `zoomed` reports. panels.css owns when it shows.
 */
export default function ChartZoomHint({ zoomed = false }: { zoomed?: boolean }) {
  return <p className="chart-zoom-hint" data-zoomed={zoomed || undefined}><span className="zoom-mouse">ctrl+scroll to zoom · drag to pan</span><span className="zoom-touch">Pinch to zoom</span></p>
}
