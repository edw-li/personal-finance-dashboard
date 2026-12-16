import { formatCurrency } from '../utils/format'
import { formatDelta } from './DeltaChip'

/** Share the amount treatment without changing the precision of a server figure. */
export default function PreviewAmount({ value, signed = false }: { value: string | null; signed?: boolean }) {
  const text = signed && value != null ? formatDelta(value, 'money') : formatCurrency(value)
  const [whole, cents] = text.split('.')
  return <strong className="sandbox-amount">{whole}{cents && <small>.{cents}</small>}</strong>
}
