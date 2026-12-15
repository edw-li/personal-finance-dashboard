import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { formatMonth } from '../../utils/format'
import { addMonths, lastNMonths } from '../../utils/months'
import { REVIEW_LABELS } from '../../api/monthReview'
import type { ReviewState } from '../../api/monthReview'
import type { TimeStatusOut } from '../../types/api'
import { chipState } from './ribbonStates'
import './shell.css'

// The app's signature device, second edition (2026-09-03 shell spec §7): a twelve-month
// window ending at the anchor that pages back to the earliest covered month, year labels where
// the year turns, a ring on the CURRENT month — which is not always the anchor, since the
// wizard anchors at max(next entry month, current month) — and TWO-TONE chips: left half
// balances, right half spending, so "entered" finally means which feed. Since 2026-09-24 (spec
// §T8) each half also says HOW it stands — provisional balances and partly entered spending are
// hatched, a month whose flows are due wears a dot (ribbonStates.ts). Click semantics belong to the
// caller: view pages select a month, the wizard edits one; the Edit link is the other verb.
export interface RibbonCoverage {
  balances: ReadonlySet<string>
  spending: ReadonlySet<string>
  reviews?: Record<string, ReviewState>
  /** coverage.net_pay — the take-home half of a month's flows (spec §T8). */
  netPay?: ReadonlySet<string>
  /** coverage.time — what each part's state is and what is due; absent on an older backend. */
  time?: TimeStatusOut | null
  /** The book's first balances month, computed once per coverage answer (review minor 4). */
  firstBalances?: string | null
}

export const RIBBON_PAGE = 12

/** The twelve months ending `page` pages before the anchor (page 0 = the anchor's own window). */
export function windowFor(anchor: string, page: number): string[] {
  return lastNMonths(addMonths(anchor, -page * RIBBON_PAGE), RIBBON_PAGE)
}

/** The page index whose window contains `month` (0 = the window ending at the anchor). */
export function pageContaining(anchor: string, month: string): number {
  const [ay, am] = anchor.split('-').map(Number)
  const [my, mm] = month.split('-').map(Number)
  const distance = ay * 12 + am - (my * 12 + mm)
  return distance <= 0 ? 0 : Math.floor(distance / RIBBON_PAGE)
}

export default function MonthRibbon({
  anchor,
  today,
  earliest,
  coverage,
  selected,
  mode,
  onSelect,
  figures,
  editHref,
  defaultMonth,
}: {
  /** The ribbon's right edge (first-of-month ISO) — the latest month it will show. */
  anchor: string
  /** The current calendar month, which wears the ring; defaults to the anchor. The wizard
   *  anchors ahead of today, so the right-edge month is not always the current one. */
  today?: string
  /** Earliest covered month across the feeds, or null while unknown (no paging back). */
  earliest: string | null
  /** Which months have balances / spending entered, or null until /coverage resolves — chips
   *  render hollow rather than claiming a month is empty. */
  coverage: RibbonCoverage | null
  selected?: string
  /** 'view' pages select a month and offer the Edit link; 'edit' IS the wizard, so it shows none. */
  mode: 'view' | 'edit'
  onSelect: (monthIso: string) => void
  /** Figure to print in a chip's label (Net worth: that month's total). */
  figures?: Record<string, string>
  /** View pages: where "Edit <month>" goes. */
  editHref?: (monthIso: string) => string
  /** View pages: the month the page shows with nothing selected — what Edit opens then. */
  defaultMonth?: string
}) {
  // ‹ › paging is real state, not a memory keyed by anchor+selection: such a key can be
  // re-matched later (Back re-selecting an old month) and revive a window the selected chip is
  // no longer in. Clicking a chip inside the visible window never jumps it either way, because
  // pageContaining maps every month of a window back to that window's own page index.
  const viewedMonth = selected ?? defaultMonth
  const [page, setPage] = useState(() => (viewedMonth ? pageContaining(anchor, viewedMonth) : 0))
  const [seen, setSeen] = useState({ anchor, viewedMonth })
  if (seen.anchor !== anchor || seen.viewedMonth !== viewedMonth) {
    // A deep link, Back, or a newly loaded default may be outside the latest 12 months.
    setSeen({ anchor, viewedMonth })
    setPage(viewedMonth ? pageContaining(anchor, viewedMonth) : 0)
  }

  const months = windowFor(anchor, page)
  // The pagers go aria-disabled with the handlers guarding, never natively disabled: paging by
  // keyboard ends ON the press that hits the boundary, and a button that disables itself under
  // the user's finger leaves the tab order — focus drops to the document and the next Tab
  // restarts from the top of the page.
  const canGoEarlier = earliest !== null && months[0] > earliest
  const canGoLater = page > 0
  const todayMonth = today ?? anchor
  // Edit opens the month ON SCREEN (2026-09-23 spec §T8): the selection, else the month the page
  // shows by default (Spending's last complete month, Net worth's current snapshot), else the
  // anchor — never simply today's month.
  const editTarget = viewedMonth ?? anchor
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  const due = coverage && chipState(editTarget, coverage).due

  return (
    <>
      <button type="button" className="ribbon-toggle" aria-label={`Choose month, ${formatMonth(editTarget)}${due ? ', ' + due : ''}`} aria-expanded={expanded} aria-controls={id}
        onClick={() => setExpanded(v => !v)}>
        {formatMonth(editTarget)}
        {due && <span className={due === 'overdue' ? 'stale' : undefined}>{due}</span>}
        <ChevronDown size={15} aria-hidden="true" />
      </button>
    <div className="ribbon" id={id} role="group" aria-label="Month coverage">
      <button
        type="button"
        className="ribbon-page"
        aria-label="Earlier months"
        aria-disabled={!canGoEarlier}
        onClick={() => {
          if (canGoEarlier) setPage((p) => p + 1)
        }}
      >
        <ChevronLeft size={14} aria-hidden="true" />
      </button>
      {months.map((month, index) => {
        const chip = coverage === null ? null : chipState(month, coverage)
        const yearTurns = index === 0 || month.slice(0, 4) !== months[index - 1].slice(0, 4)
        const figure = figures?.[month]
        const reviewState = coverage?.reviews?.[month]
        const label = `${formatMonth(month)} — ${figure ? `${figure} — ` : ''}${reviewState ? `${REVIEW_LABELS[reviewState]} · ` : ''}${chip?.words ?? 'coverage unknown'}`
        const classes = [
          'month-chip2',
          chip !== null && chip.balances !== 'empty' ? 'has-balances' : '',
          chip?.balances === 'partial' ? 'balances-provisional' : '',
          chip?.flows === 'full' ? 'has-spending' : '',
          chip?.flows === 'partial' ? 'spending-partial' : '',
          chip?.due === 'due' ? 'is-due' : '',
          chip?.due === 'overdue' ? 'is-overdue' : '',
          month === todayMonth ? 'is-today' : '',
          month === viewedMonth ? 'selected' : '',
          reviewState ? `review-${reviewState}` : '',
        ]
          .filter(Boolean)
          .join(' ')
        return (
          <span className="ribbon-slot" key={month}>
            {/* Calendar fact, not coverage: printing the year only once /coverage lands would
                grow the sticky row under the reader mid-load. */}
            {yearTurns && (
              <span className="ribbon-year" aria-hidden="true">
                {month.slice(0, 4)}
              </span>
            )}
            <button
              type="button"
              className={classes}
              title={label}
              aria-label={label}
                aria-current={month === todayMonth ? 'date' : undefined}
              aria-pressed={viewedMonth == null ? undefined : month === viewedMonth}
              onClick={() => onSelect(month)}
            >
              <span className="month-chip2-dot" aria-hidden="true" />
              <span className="month-chip2-label">{formatMonth(month).slice(0, 3)}</span>
            </button>
          </span>
        )
      })}
      <button
        type="button"
        className="ribbon-page"
        aria-label="Later months"
        aria-disabled={!canGoLater}
        onClick={() => {
          if (canGoLater) setPage((p) => Math.max(0, p - 1))
        }}
      >
        <ChevronRight size={14} aria-hidden="true" />
      </button>
      {mode === 'view' && editHref !== undefined && (
        <Link
          className="ribbon-edit"
          to={editHref(editTarget)}
          aria-label={`Edit ${formatMonth(editTarget)} in the wizard`}
        >
          Edit {formatMonth(editTarget)} ↗
        </Link>
      )}
    </div>
    </>
  )
}
