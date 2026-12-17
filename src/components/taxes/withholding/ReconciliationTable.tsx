import { Fragment, useId, useState } from 'react'
import type { CSSProperties, MouseEvent } from 'react'
import { ChevronRight } from 'lucide-react'
import BusyButton from '../../feedback/BusyButton'
import InfoHint from '../../InfoHint'
import type { Reconciliation, ReconciliationRow } from '../../../types/api'
import { formatCurrency } from '../../../utils/format'
import {
  differenceText,
  effectShort,
  flagDetail,
  leadLine,
  matchedParts,
  projectedDetail,
  projectsWord,
  rowKeyOf,
  typedDetail,
  typedText,
} from '../reconciliation'
import type { TaxNavigate } from '../taxSections'
import { effectBar, effectScale, sharedPaycheckDetail } from '../withholdingTrack'

const NONE: readonly string[] = []

/** The rows of one person, in the server's order (which is already person by person). */
function byPerson(rows: ReconciliationRow[]): { name: string; rows: ReconciliationRow[] }[] {
  const groups: { name: string; rows: ReconciliationRow[] }[] = []
  for (const row of rows) {
    const name = row.person_name ?? 'You'
    const last = groups[groups.length - 1]
    if (last !== undefined && last.name === name) last.rows.push(row)
    else groups.push({ name, rows: [row] })
  }
  return groups
}

/**
 * "Your inputs vs your records" (2026-09-23 spec §W4; 2026-12-16 secondary tabs spec §1.6): each
 * typed input beside what Paycheck, Comp and ESPP project for it, grouped by person, with the tax
 * each difference moves. Only the lines that differ show at rest; the rest are one toggle away.
 * Every figure is the server's; the bars are display geometry on its tax effects. The row is the
 * door to Inputs, and the one write is the RSU row's Apply chip, while the figures differ.
 */
export default function ReconciliationTable({
  rec,
  year,
  applying,
  applyError,
  onApply,
  goTo,
  kept = NONE,
  onToggle,
}: {
  rec: Reconciliation
  year: number
  applying: string | null
  applyError: { key: string; message: string } | null
  /** Present only when the page can complete an Apply (it remounts the inputs form). */
  onApply?: (row: ReconciliationRow, anchor: HTMLElement) => void
  goTo?: TaxNavigate
  /** Rows the reader just applied (`key:person_id`): shown even once they match, so the focus the
   *  Apply handed to the row's door has a row to stay in — until the toggle is pressed. */
  kept?: readonly string[]
  /** The toggle was pressed: the panel lets go of `kept`. */
  onToggle?: () => void
}) {
  const headingId = useId()
  const tableId = useId()
  // Local, and closed on every mount: the matching lines are the exception a reader asks for.
  const [showAll, setShowAll] = useState(false)
  const matched = rec.rows.length > 0 ? matchedParts(rec.balance_if_matched) : null
  const groups = byPerson(rec.rows)
  const named = groups.length > 1 || (groups[0]?.name ?? 'You') !== 'You'
  const isKept = (row: ReconciliationRow) => kept.includes(rowKeyOf(row))
  // The matching lines the toggle hides or shows — a kept row is on screen either way.
  const quiet = rec.rows.filter((row) => !row.flagged && !isKept(row)).length
  const visible = (row: ReconciliationRow) => row.flagged || showAll || isKept(row)
  const anyVisible = rec.rows.some(visible)
  const scale = effectScale(rec.rows)
  const columns = goTo === undefined ? 6 : 7
  return (
    <section className="wio-recon" aria-labelledby={headingId}>
      <div className="wio-recon-head">
        <h3 className="eyebrow" id={headingId}>
          Your inputs vs your records
          <InfoHint text="Your typed tax inputs beside what your paycheck profiles, RSU grants and ESPP lots project for the same year, and the tax each difference moves. Nothing is written: the balance above stays the one on your typed inputs — fix a line in Inputs when your records are right." />
        </h3>
        {matched !== null && (
          <span className="wio-matched">
            {matched.label}{' '}
            <b className={matched.tone === 'neutral' ? undefined : `delta-${matched.tone}`}>{matched.value}</b>
          </span>
        )}
      </div>
      {rec.rows.length > 0 && (
        <>
          <p className={`recon-lead${rec.flagged_count > 0 ? ' is-flagged' : ''}`}>{leadLine(rec)}</p>
          <div className="recon-scroll" id={tableId} hidden={!anyVisible}>
            <table className="data-table recon-table">
              <thead>
                <tr>
                  <th scope="col">Line</th>
                  <th scope="col">Your inputs</th>
                  <th scope="col">Your records</th>
                  <th scope="col" className="num">
                    Difference
                  </th>
                  <th scope="col" className="num">
                    <span className="wio-th-axis">
                      <span className="wio-axis-words" aria-hidden="true">
                        <span>lowers tax</span>
                        <span>raises tax</span>
                      </span>
                      <span>Tax effect</span>
                    </span>
                  </th>
                  <th scope="col">
                    <span className="visually-hidden">Actions</span>
                  </th>
                  {goTo !== undefined && (
                    <th scope="col">
                      <span className="visually-hidden">Open</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {groups.map((group) => {
                  const shown = group.rows.filter(visible)
                  if (shown.length === 0) return null
                  // Shared by the whole group, but printed only above a paycheck row it describes.
                  const shared = sharedPaycheckDetail(group.rows, year)
                  const headed = shared !== null && shown.some((row) => row.source === 'paycheck') ? shared : null
                  return (
                    <Fragment key={group.name}>
                      {(named || headed !== null) && (
                        <tr className="recon-person">
                          <th scope="row" colSpan={columns}>
                            {group.name}
                            {headed !== null && (
                              <>
                                {' '}
                                <span className="recon-person-detail">Paycheck projects {headed}</span>
                              </>
                            )}
                          </th>
                        </tr>
                      )}
                      {shown.map((row) => (
                        <Row
                          key={`${row.person_id ?? 'you'}:${row.key}`}
                          row={row}
                          year={year}
                          shared={row.source === 'paycheck' ? headed : null}
                          scale={scale}
                          applying={applying}
                          applyError={applyError}
                          onApply={onApply}
                          goTo={goTo}
                        />
                      ))}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
      {(rec.notes.length > 0 || quiet > 0) && (
        <div className="wio-recon-foot">
          {/* Keyed by position: two notes can say the same sentence (two lots sold the same day
              without a price), and a text key would clash. The list is the server's, in order. */}
          <div className="wio-recon-notes">
            {rec.notes.map((note, index) => (
              <p className="drill-hint recon-note" key={index}>
                {note}
              </p>
            ))}
          </div>
          {quiet > 0 && (
            <button
              type="button"
              className="wio-more"
              aria-expanded={showAll}
              aria-controls={tableId}
              onClick={() => {
                setShowAll((open) => !open)
                onToggle?.()
              }}
            >
              {`${showAll ? 'Hide' : 'Show'} ${quiet} matching ${quiet === 1 ? 'line' : 'lines'}`}
            </button>
          )}
        </div>
      )}
    </section>
  )
}

function Row({
  row,
  year,
  shared,
  scale,
  applying,
  applyError,
  onApply,
  goTo,
}: {
  row: ReconciliationRow
  year: number
  /** The detail the person's header already prints for this paycheck row, or null. */
  shared: string | null
  scale: number
  applying: string | null
  applyError: { key: string; message: string } | null
  onApply?: (row: ReconciliationRow, anchor: HTMLElement) => void
  goTo?: TaxNavigate
}) {
  const typedNote = typedDetail(row)
  const projectedNote = projectedDetail(row, year)
  // Why a flagged RSU row differs (review finding 3): judged at the month's reference close,
  // while the figures are on today's quote.
  const flagNote = flagDetail(row, year)
  const whose = row.person_name ?? 'you'
  const bar = effectBar(row.tax_effect, scale)
  const rowKey = rowKeyOf(row)
  const open = goTo === undefined ? undefined : () => goTo('inputs', { key: row.typed_keys[0], personId: row.person_id })
  // The row is a pointer target for the chevron's action; a click that began on a control inside
  // it (Apply, the chevron itself) is that control's alone.
  const onRowClick =
    open === undefined
      ? undefined
      : (event: MouseEvent<HTMLTableRowElement>) => {
          // A drag or double-click that selected a figure ends in a click: it was not a door.
          if (window.getSelection()?.toString()) return
          if ((event.target as Element).closest('button, a, input, select, textarea, label, summary, [role="button"]') !== null) return
          open()
        }
  const className = [row.flagged ? 'is-flagged' : 'is-quiet', open === undefined ? '' : 'is-door'].filter(Boolean).join(' ')
  return (
    <tr className={className} aria-label={`${row.label} — ${whose}`} onClick={onRowClick}>
      <td className="recon-line">
        {row.label}
        {/* The warn register in words as well as colour. */}
        {row.flagged && <span className="visually-hidden"> differs</span>}
      </td>
      <td>
        <span className="recon-figure">{typedText(row)}</span>
        {typedNote !== null && <span className="recon-detail">{typedNote}</span>}
      </td>
      <td>
        {shared === null && <span className="recon-source">{projectsWord(row)} </span>}
        <span className="recon-figure">{formatCurrency(row.projected)}</span>
        {projectedNote !== null && projectedNote !== shared && <span className="recon-detail">{projectedNote}</span>}
        {flagNote !== null && <span className="recon-detail">{flagNote}</span>}
      </td>
      <td className="num">{differenceText(row.difference)}</td>
      <td className="num">
        <span className="wio-effect">
          <span className="wio-div" aria-hidden="true">
            {bar !== null && <span className={`is-${bar.side}`} style={{ '--w': `${bar.pct}%` } as CSSProperties} />}
          </span>
          <span className="wio-effect-figure">{effectShort(row.tax_effect, flagNote !== null)}</span>
        </span>
      </td>
      <td className="recon-actions">
        {row.apply !== null && onApply !== undefined && (
          <BusyButton
            type="button"
            className="button chip"
            busy={applying === rowKey}
            inert={applying !== null}
            aria-label="Apply vest income to W-2 inputs"
            // The row's own label and person — the server's target, never a hard-coded input or
            // "the primary".
            title={`Set ${row.label} to ${formatCurrency(row.apply.value)} for ${whose}`}
            onClick={(event) => onApply(row, event.currentTarget)}
          >
            Apply
          </BusyButton>
        )}
        {applyError?.key === rowKey && (
          <span className="feedback-status is-error" role="alert">
            {applyError.message}
          </span>
        )}
      </td>
      {open !== undefined && (
        <td className="wio-go">
          <button type="button" className="wio-go-button" aria-label={`Open Inputs — ${row.label}, ${whose}`} onClick={open}>
            <ChevronRight aria-hidden="true" />
          </button>
        </td>
      )}
    </tr>
  )
}
