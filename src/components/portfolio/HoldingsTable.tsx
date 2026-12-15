import { useMemo, useRef, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import type { HoldingOut, SparklinesResponse } from '../../types/api'
import { formatCurrency, formatDate, formatPct, formatShares } from '../../utils/format'
import { isStaleQuote } from '../../utils/staleness'
import TableScroll from '../TableScroll'
import PortfolioWeight from './PortfolioWeight'
import Sparkline from './Sparkline'
import './portfolio.css'

type SortKey =
  | 'ticker' | 'shares' | 'price' | 'day_change_pct' | 'market_value' | 'weight_pct'
  | 'unrealized_gl' | 'yield_pct' | 'yoc_pct' | 'xirr_pct' | 'dividends_collected'

const COLUMNS: { key: SortKey; label: string; numeric: boolean }[] = [
  { key: 'ticker', label: 'Ticker', numeric: false },
  { key: 'shares', label: 'Shares', numeric: true },
  { key: 'price', label: 'Price', numeric: true },
  { key: 'day_change_pct', label: 'Day', numeric: true },
  { key: 'market_value', label: 'Market value', numeric: true },
  { key: 'weight_pct', label: 'Weight', numeric: true },
  { key: 'unrealized_gl', label: 'Unrealized', numeric: true },
  { key: 'yield_pct', label: 'Yield', numeric: true },
  { key: 'yoc_pct', label: 'YOC', numeric: true },
  { key: 'xirr_pct', label: 'XIRR', numeric: true },
  { key: 'dividends_collected', label: 'Dividends', numeric: true },
]

function sortValue(h: HoldingOut, key: SortKey): number | string {
  if (key === 'ticker') return h.ticker
  const raw = h[key]
  // nulls sort as -Infinity: bottom in the default descending order (ascending puts
  // them first — accepted; a null is "least" either way)
  return raw === null ? Number.NEGATIVE_INFINITY : Number(raw)
}

function tone(value: string | null): string {
  if (value === null) return ''
  const n = Number(value)
  return n > 0 ? 'pos' : n < 0 ? 'neg' : ''
}

export default function HoldingsTable({
  holdings,
  sparklines,
  selectedTicker = null,
  onSelect,
}: {
  holdings: HoldingOut[]
  // Partial record (Task 12 review M1): a held security with no bars is ABSENT, so the
  // `?? []` at the call site below is type-required, not defensive.
  sparklines: SparklinesResponse
  /** The row whose detail panel is open — the page's state, echoed here as highlight. */
  selectedTicker?: string | null
  /** Row-click drill-in (NetWorthPage's accounts-table pattern); rows stay inert without it. */
  onSelect?: (ticker: string) => void
}) {
  const [sortKey, setSortKey] = useState<SortKey>('market_value')
  const [descending, setDescending] = useState(true)
  const boxRef = useRef<HTMLDivElement>(null)

  const sorted = useMemo(() => {
    const rows = [...holdings]
    rows.sort((a, b) => {
      const va = sortValue(a, sortKey)
      const vb = sortValue(b, sortKey)
      const cmp = typeof va === 'string' ? va.localeCompare(vb as string) : va - (vb as number)
      return descending ? -cmp : cmp
    })
    return rows
  }, [holdings, sortKey, descending])

  const onSort = (key: SortKey) => {
    // A sort is a new list, read from its first row (Task 5 review). The pinned header lets a reader
    // sort from row 40, and a keyed re-sort only MOVES the row nodes, so the box's scroll anchoring
    // chased them — measured in Edge on a 73-row box at scrollTop 1000: the rows on screen stayed on
    // screen (the sort looked like it did nothing), or unrelated mid-list rows came up. Reset BEFORE
    // the state update: at offset 0 anchoring has nothing to chase, and the commit shows the new top.
    if (boxRef.current) boxRef.current.scrollTop = 0
    if (key === sortKey) {
      setDescending((d) => !d)
    } else {
      setSortKey(key)
      setDescending(COLUMNS.find((c) => c.key === key)!.numeric)
    }
  }

  if (holdings.length === 0) {
    return <p className="empty-note">No holdings yet — add transactions in Manage.</p>
  }
  return (
    <TableScroll className="holdings-scroll" label="Holdings table" ref={boxRef}>
      <table className="port-table">
        <thead>
          <tr>
            {COLUMNS.map(({ key, label, numeric }) => (
              <th
                key={key}
                className={numeric ? 'num' : 'col-identity'}
                aria-sort={
                  key === sortKey ? (descending ? 'descending' : 'ascending') : undefined
                }
              >
                <button type="button" className="th-sort" onClick={() => onSort(key)}>
                  {label}
                  {key === sortKey && <span aria-hidden="true">{descending ? ' ↓' : ' ↑'}</span>}
                </button>
              </th>
            ))}
            <th className="chart-col">1Y</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((h) => (
            <tr
              key={h.security_id}
              // Whole-row click for the mouse, the .row-toggle button below for the
              // keyboard — the NetWorthPage accounts-table recipe, selection highlight
              // included. The hover affordance is conditional on onSelect for the same
              // reason the cursor is: a row that does nothing must not look clickable.
              className={onSelect ? 'row-click' : undefined}
              onClick={onSelect ? () => onSelect(h.ticker) : undefined}
              style={
                onSelect
                  ? {
                      cursor: 'pointer',
                      background: h.ticker === selectedTicker ? 'var(--surface-2)' : undefined,
                    }
                  : undefined
              }
            >
              <td className="col-identity">
                <div className="ticker-cell">
                  <span className="ticker">
                    {onSelect ? (
                      <button
                        type="button"
                        className="row-toggle"
                        aria-pressed={h.ticker === selectedTicker}
                        aria-label={`Toggle ${h.ticker} details`}
                        onClick={(e) => {
                          e.stopPropagation()
                          onSelect(h.ticker)
                        }}
                      >
                        {h.ticker}
                      </button>
                    ) : (
                      h.ticker
                    )}
                    {h.is_manual_priced && <span className="badge">manual</span>}
                    {h.warnings.length > 0 && (
                      <span
                        title={h.warnings.join('; ')}
                        role="img"
                        aria-label={h.warnings.join('; ')}
                        className="warn-icon"
                      >
                        <AlertTriangle size={13} aria-hidden="true" />
                      </span>
                    )}
                  </span>
                  {/* title: the CSS clamps long names to an ellipsis (the fit budget in
                      portfolio.css), so the full text has to live somewhere reachable. */}
                  <span className="sub" title={h.name}>
                    {h.name}
                  </span>
                </div>
              </td>
              <td className="num">{formatShares(h.shares)}</td>
              <td className="num">
                {formatCurrency(h.price)}
                {h.quoted_at && isStaleQuote(h.quoted_at) && (
                  <span className="sub stale"> as of {formatDate(h.quoted_at)}</span>
                )}
              </td>
              <td className={`num ${tone(h.day_change_pct)}`}>{formatPct(h.day_change_pct)}</td>
              <td className="num">{formatCurrency(h.market_value)}</td>
              <td className="num"><PortfolioWeight value={h.weight_pct} /></td>
              <td className={`num ${tone(h.unrealized_gl)}`}>
                {formatCurrency(h.unrealized_gl)}
                {h.unrealized_gl_pct !== null && (
                  <span className="sub"> {formatPct(h.unrealized_gl_pct)}</span>
                )}
              </td>
              <td className="num">{formatPct(h.yield_pct, { signed: false, decimals: 2 })}</td>
              <td className="num">{formatPct(h.yoc_pct, { signed: false, decimals: 2 })}</td>
              <td className="num">{formatPct(h.xirr_pct)}</td>
              <td className="num">{formatCurrency(h.dividends_collected)}</td>
              <td className="chart-col">
                <Sparkline points={sparklines[h.ticker] ?? []} label={h.ticker} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  )
}
