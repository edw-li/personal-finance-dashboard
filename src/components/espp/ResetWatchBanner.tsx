import type { EsppResetSuggestion, EsppResetWatchOut } from '../../types/api'
import { resetWatchSentence } from '../../utils/espp'
import { formatCurrency, formatDate } from '../../utils/format'
import InfoHint from '../InfoHint'

/**
 * The price reset watch (2026-12-06 ESPP policy spec §5). It shows:
 * - the next purchase at risk, when the quote sits below its subscription price;
 * - one "Add reset offering" per past purchase that closed below its subscription price with no
 *   offering after it.
 *
 * It WATCHES and SUGGESTS: the reset rule is the plan's, and its documents only link to it. So
 * nothing here writes — a suggestion opens the offerings form seeded, for the user to check and
 * add.
 */
export default function ResetWatchBanner({
  ticker,
  watch,
  onAdd,
}: {
  ticker: string | null
  watch: EsppResetWatchOut
  onAdd: (suggestion: EsppResetSuggestion) => void
}) {
  const below = watch.below_subscription
  if (below === null && watch.suggested_offerings.length === 0) return null
  return (
    <section className="card espp-reset-watch" aria-label="Price reset watch">
      <h2 className="eyebrow">
        Price reset watch
        <InfoHint text="Your plan's reset rule decides whether a purchase below the subscription price moves you to a new offering — the plan documents only link to it. This card watches the quote and suggests; it never changes your offerings." />
      </h2>
      {below !== null && <p className="drill-hint espp-warning">{resetWatchSentence(ticker, below)}</p>}
      {watch.suggested_offerings.length > 0 && (
        <ul className="espp-checks">
          {watch.suggested_offerings.map((suggestion) => (
            <li key={suggestion.after_purchase}>
              {`The ${formatDate(suggestion.after_purchase)} purchase closed below its subscription price. If your plan reset you, the next offering starts ${formatDate(suggestion.offering_start)}${
                suggestion.subscription_price === null ? '' : ` at ${formatCurrency(suggestion.subscription_price)}`
              }. `}
              <button
                type="button"
                className="button"
                aria-label={`Add reset offering starting ${formatDate(suggestion.offering_start)}`}
                onClick={() => onAdd(suggestion)}
              >
                Add reset offering
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
