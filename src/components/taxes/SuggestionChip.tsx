import './taxes.css'

/**
 * The grey offer beside a box: where a figure comes from and what it is — "suggested $210,000.00"
 * on an Inputs row, "last year's $14,600.00" on a Tax tables figure (2026-12-07 spec §10.2) — and
 * an Apply that fills the box with it. It never writes anything: the form's own Save does, so
 * nothing is applied without the press. One component, so the two read and behave as one chip.
 */
export default function SuggestionChip({
  word,
  figure,
  label,
  onApply,
}: {
  /** Where the figure comes from: "suggested" (a sheet formula, a profile's offer) or "last year's". */
  word: string
  /** The figure as it reads outside a box ("$14,600.00"). */
  figure: string
  /** The row's label: the Apply button's accessible name carries it. */
  label: string
  onApply: () => void
}) {
  return (
    <>
      <span className="tax-suggestion-value" title={figure}>
        {word} {figure}
      </span>
      <button
        type="button"
        className="chip"
        aria-label={`Apply suggestion for ${label}`}
        title={`Apply ${figure}`}
        onClick={onApply}
      >
        Apply
      </button>
    </>
  )
}
