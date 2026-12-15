/** Decorative only. The adjoining figure keeps its full value, including overages. */
export default function ProportionTrack({ ratio }: { ratio: number }) {
  if (!Number.isFinite(ratio)) return null
  return (
    <span className="proportion-track" aria-hidden="true">
      <span style={{ width: `${Math.min(1, Math.max(0, ratio)) * 100}%` }} />
    </span>
  )
}
