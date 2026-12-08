import { useState } from 'react'
import { Check } from 'lucide-react'
import { Link } from 'react-router-dom'
import { FILING_STATUS_LABELS } from '../../api/taxes'
import Disclosure from '../Disclosure'
import BusyButton from '../feedback/BusyButton'
import InfoHint from '../InfoHint'
import Feed from '../shell/Feed'
import { FEED_SKELETON } from '../skeletonMetrics'
import StatTile from '../StatTile'
import type { ComparisonReturn, ComparisonScenario, FilingComparison, FilingStatus } from '../../types/api'
import { formatCurrency } from '../../utils/format'
import {
  HOUSEHOLD_SETTINGS,
  LINE_ROWS,
  STANDING_NOTES,
  deductionText,
  differenceText,
  extraDoors,
  filingHeadline,
  isFilingStatus,
  isRecommendedColumn,
  payrollNote,
  returnDeductionText,
  returnTitle,
  scenarioNotes,
  scenarioTiles,
  scenarioTitle,
  scenarioWarnings,
} from './filingComparison'
import './taxes.css'

export interface FilingStatusPanelProps {
  /** The page's comparison for the year and status on screen; null while there is none (the
   *  first load, a failure, a year switch or a status flip in flight). */
  comparison: FilingComparison | null
  /** A comparison is on its way: the ghost before the first one, the dim over a refresh. */
  busy: boolean
  /** The comparison's own failure, already worded; the year's editors are unaffected. */
  error: string | null
  onRetry: () => void
  /** The page's changeFromComparison: changeFilingStatus's change-logged PATCH, whose toast offers
   *  Undo (§12.4), then focus on the scope row's year chip, since this button goes with its answer. */
  onChangeStatus: (next: FilingStatus, anchor: HTMLElement) => Promise<boolean>
  /** The page's status PATCH is in flight, whoever started it. */
  changing: boolean
  /** The page is mid-write or mid-load: the Change button goes quiet. */
  locked: boolean
  /** Opens Tax tables on one status' tab (`?section=tables&status=…`). */
  onOpenTables: (status: FilingStatus) => void
}

type CardProps = Omit<FilingStatusPanelProps, 'comparison' | 'error' | 'onRetry'>

// The Filing status view (2026-12-07 filing-status spec §12): the year priced under each status
// it can use. The page owns the feed — the Summary's one-line note reads the same answer — and
// this panel renders it; every word comes from filingComparison.ts.
export default function FilingStatusPanel({ comparison, busy, error, onRetry, ...card }: FilingStatusPanelProps) {
  return (
    <Feed
      data={comparison}
      error={error}
      busy={busy}
      staleNoun="the comparison"
      retry={onRetry}
      retryLabel="Retry the filing-status comparison"
      skeleton={{ height: FEED_SKELETON.taxesFiling, label: 'Loading the filing-status comparison…' }}
    >
      {(c) => <ComparisonCard c={c} busy={busy} {...card} />}
    </Feed>
  )
}

// A door into Tax tables on one status' tab — the column's missing pieces are entered there.
function TablesDoor({
  status,
  onOpenTables,
}: {
  status: FilingStatus
  onOpenTables: (status: FilingStatus) => void
}) {
  return (
    <button type="button" className="button" onClick={() => onOpenTables(status)}>
      Open {FILING_STATUS_LABELS[status]} tables
    </button>
  )
}

// The green pill's words, after a check mark the text already says (2026-12-08 tax-tables redesign spec
// §1): colour is never the only sign of the recommendation. A tile's words are its model's badge.
function RecommendedMark({ text = 'Recommended' }: { text?: string }) {
  return (
    <>
      <Check size={12} strokeWidth={3} aria-hidden="true" />
      {text}
    </>
  )
}

// One cell per return, across the columns that have returns. `cellClass` is the column's: the
// recommended status' returns wear its wash.
function cells(
  scenarios: ComparisonScenario[],
  read: (r: ComparisonReturn) => string,
  cellClass: (s: ComparisonScenario) => string,
) {
  return scenarios.flatMap((s) =>
    s.returns.map((r, i) => (
      <td key={`${s.filing_status}-${i}`} className={cellClass(s)}>
        {read(r)}
      </td>
    )),
  )
}

function ComparisonCard({
  c,
  busy,
  onChangeStatus,
  changing,
  locked,
  onOpenTables,
}: CardProps & { c: FilingComparison }) {
  // This button's own press: it spins for the change IT asked for, never for one the scope
  // row's dialog started (that one only quiets it, through `locked`).
  const [asked, setAsked] = useState(false)
  const headline = filingHeadline(c)
  const doors = extraDoors(c, headline)
  const tiles = scenarioTiles(c)
  const notes = scenarioNotes(c)
  const warnings = scenarioWarnings(c)
  const payroll = payrollNote(c)
  const recommended = c.recommended
  // The column the comparison recommends, when it recommends one (isRecommendedColumn: a married
  // year's cheaper option — the test that badges its tile in scenarioTiles, so the tile below keys on
  // that badge): its header and every cell of it wear the green (2026-12-08 tax-tables redesign spec
  // §1). A scenario's status is unique among the columns.
  const greenColumn = c.scenarios.find((s) => isRecommendedColumn(c, s))?.filing_status ?? null
  const numClass = (s: ComparisonScenario) => (s.filing_status === greenColumn ? 'num is-recommended' : 'num')
  const withReturns = c.scenarios.filter((s) => s.returns.length > 0)
  // "Show each return" only says something when some column is more than one return.
  const split = c.scenarios.some((s) => s.returns.length > 1)
  return (
    <section className="card">
      <h2 className="eyebrow">
        Filing status — {c.year}
        <InfoHint text="Each column walks its own status’ tables and deductions & credits over the same stored inputs. Social Security and Disability come from the year’s own status in every column, so each difference is the filing status alone." />
      </h2>
      <div className="filing-headline">
        {headline.lines.map((line) => (
          <p key={line.text} className="filing-headline-line">
            {line.text}
            {line.tablesFor !== undefined && (
              <>
                {' '}
                <TablesDoor status={line.tablesFor} onOpenTables={onOpenTables} />
              </>
            )}
          </p>
        ))}
        {headline.caution !== null && <p className="filing-headline-caution">{headline.caution}</p>}
        {headline.marriageDate !== null && (
          <p className={headline.marriageDate.muted ? 'drill-hint' : 'filing-headline-line'}>
            {headline.marriageDate.text}{' '}
            <Link to={HOUSEHOLD_SETTINGS}>Open Settings → Household</Link>
          </p>
        )}
        {recommended !== null && recommended !== c.filing_status && (
          <BusyButton
            type="button"
            className="button button-primary"
            busy={asked && changing}
            // Quiet while the page is mid-write or mid-load, and while this answer is being asked
            // again: a change pressed then would act on figures about to be replaced.
            inert={locked || busy}
            onClick={(event) => {
              setAsked(true)
              // The page reports a refusal on its own banner; a rejection must not outlive the press.
              void onChangeStatus(recommended, event.currentTarget)
                .catch(() => {})
                .finally(() => setAsked(false))
            }}
          >
            Change {c.year} to {FILING_STATUS_LABELS[recommended]}
          </BusyButton>
        )}
      </div>
      {payroll !== null && (
        <div className="tax-warnings">
          <p>
            {payroll}
            {/* A status the app does not know has no tab to open. */}
            {isFilingStatus(c.filing_status) && (
              <>
                {' '}
                <TablesDoor status={c.filing_status} onOpenTables={onOpenTables} />
              </>
            )}
          </p>
        </div>
      )}
      {/* One tile per column (§12.2). The reference sits in a slot for its muted figure, and the
          recommended option in one for its green (2026-12-08 redesign §1); the tile fence allows a
          slot with exactly one tile in it, and nothing else. */}
      <div className="kpi-row">
        {tiles.map((tile) =>
          tile.reference ? (
            <div key={tile.status} className="stat-tile-slot filing-reference">
              <StatTile
                label={tile.label}
                value={tile.value}
                unit={tile.unit}
                delta={tile.delta}
                tone={tile.tone}
                direction="none"
              />
            </div>
          ) : tile.badge !== undefined ? (
            <div key={tile.status} className="stat-tile-slot filing-recommended">
              <StatTile
                label={tile.label}
                value={tile.value}
                delta={tile.delta}
                tone={tile.tone}
                direction="none"
                badge={
                  <span className="filing-recommended-badge">
                    <RecommendedMark text={tile.badge} />
                  </span>
                }
              />
            </div>
          ) : (
            <StatTile
              key={tile.status}
              label={tile.label}
              value={tile.value}
              delta={tile.delta}
              tone={tile.tone}
              direction="none"
            />
          ),
        )}
      </div>
      {doors.map((door) => (
        <p key={door.text} className="filing-door">
          {door.text}{' '}
          <TablesDoor status={door.status} onOpenTables={onOpenTables} />
        </p>
      ))}
      {/* A named stop the arrow keys scroll when the columns outgrow the card (TableScroll's focus
          stop, without its cap): the caption's words name the region too. */}
      <div
        className="filing-table-scroll"
        role="region"
        aria-label={`Total tax for ${c.year} under each filing status`}
        tabIndex={0}
      >
        <table className="data-table filing-table">
          <caption className="visually-hidden">Total tax for {c.year} under each filing status</caption>
          <thead>
            <tr>
              <th scope="col">Tax</th>
              {c.scenarios.map((s) => (
                <th key={s.filing_status} scope="col" className={numClass(s)}>
                  {scenarioTitle(s)}
                  {s.filing_status === greenColumn && (
                    <>
                      {' '}
                      <span className="badge badge-recommended">
                        <RecommendedMark />
                      </span>
                    </>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {LINE_ROWS.map((line) => (
              <tr key={line.key}>
                <th scope="row">{line.label}</th>
                {c.scenarios.map((s) => (
                  <td key={s.filing_status} className={numClass(s)}>
                    {formatCurrency(s.lines?.[line.key])}
                  </td>
                ))}
              </tr>
            ))}
            <tr className="filing-total-row">
              <th scope="row">Total</th>
              {c.scenarios.map((s) => (
                <td key={s.filing_status} className={numClass(s)}>
                  {formatCurrency(s.total_tax)}
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row">Difference</th>
              {c.scenarios.map((s) => (
                <td key={s.filing_status} className={numClass(s)}>
                  {differenceText(s)}
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row">Deduction</th>
              {c.scenarios.map((s) => (
                <td key={s.filing_status} className={numClass(s)}>
                  {deductionText(s)}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      {split && (
        <Disclosure summary="Show each return" className="filing-returns">
          <div
            className="filing-table-scroll"
            role="region"
            aria-label={`Each return behind the ${c.year} comparison`}
            tabIndex={0}
          >
            <table className="data-table filing-table">
              <caption className="visually-hidden">Each return behind the {c.year} comparison</caption>
              <thead>
                <tr>
                  <th scope="col" rowSpan={2}>
                    Tax
                  </th>
                  {withReturns.map((s) => (
                    // scope="col", not "colgroup": the table has no <colgroup> to point at, and a
                    // header spanning columns covers each column it spans (AccountsCard's rule).
                    <th key={s.filing_status} scope="col" colSpan={s.returns.length} className={numClass(s)}>
                      {scenarioTitle(s)}
                    </th>
                  ))}
                </tr>
                <tr>
                  {withReturns.flatMap((s) =>
                    s.returns.map((r, i) => (
                      <th key={`${s.filing_status}-${i}`} scope="col" className={numClass(s)}>
                        {returnTitle(s, r)}
                      </th>
                    )),
                  )}
                </tr>
              </thead>
              <tbody>
                {LINE_ROWS.map((line) => (
                  <tr key={line.key}>
                    <th scope="row">{line.label}</th>
                    {cells(withReturns, (r) => formatCurrency(r.lines[line.key]), numClass)}
                  </tr>
                ))}
                <tr className="filing-total-row">
                  <th scope="row">Total</th>
                  {cells(withReturns, (r) => formatCurrency(r.total_tax), numClass)}
                </tr>
                <tr>
                  <th scope="row">AGI</th>
                  {cells(withReturns, (r) => formatCurrency(r.agi), numClass)}
                </tr>
                <tr>
                  <th scope="row">Deduction</th>
                  {cells(withReturns, returnDeductionText, numClass)}
                </tr>
              </tbody>
            </table>
          </div>
        </Disclosure>
      )}
      {(notes.length > 0 || warnings.length > 0) && (
        // The comparison's own notes, then the engine's warnings: verbatim, in the muted register
        // SummaryPanel gives the year's (React text nodes, escaped by construction).
        <div className="tax-warnings">
          {notes.map((note, i) => (
            // Index key: a fixed list, rendered straight from the payload.
            <p key={`note-${i}`}>{note}</p>
          ))}
          {warnings.map((warning) => (
            // Distinct by construction: scenarioWarnings names each sentence once.
            <p key={`warning-${warning}`}>{warning}</p>
          ))}
        </div>
      )}
      {c.married_at_year_end && (
        <div className="filing-notes">
          {STANDING_NOTES.map((note) => (
            <p key={note} className="drill-hint">
              {note}
            </p>
          ))}
        </div>
      )}
    </section>
  )
}
