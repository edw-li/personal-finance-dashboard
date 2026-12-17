// The one verb that closes the "Unclassified" gap (2026-09-13 polish §13), spelled the same
// wherever it appears — the unclassified note, the slice detail, the targets form. Primary by
// default; the targets form passes the quiet class because Save/Activate are that form's primaries,
// and the unclassified note because it is an advisory row (2026-12-16 secondary tabs spec §4).
export default function ClassifyButton({ count, onClick, className = 'button button-primary' }: {
  count: number
  onClick: () => void
  className?: string
}) {
  return (
    <button type="button" className={`${className} allocation-classify`} onClick={onClick}>
      Classify these {count} {count === 1 ? 'holding' : 'holdings'}
    </button>
  )
}
