import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { HTMLAttributes, ReactNode } from 'react'
import { X } from 'lucide-react'
import { collapseOut, growIn } from '../feedback/rowMotion'
import type { RowCollapse } from '../feedback/rowMotion'
import { prefersReducedMotion } from '../useReducedMotion'
import { MOTION_MS } from '../../theme/motion'
import '../feedback/feedback.css'

/** One selected account as the accounts table prints it: every figure is the table's own string. */
export interface ReadoutRow {
  id: number
  name: string
  /** The account's chart slot, as a CSS colour (`var(--chart-N)`). */
  color: string
  balance: string
  change: string
  /** The table's change-percent cell, as the table draws it. */
  pct: ReactNode
}

type RowLink = HTMLAttributes<HTMLTableRowElement> & { 'data-related'?: boolean }

interface Leaving {
  row: ReadoutRow
  /** Where it stood, so it rolls up in its own place. */
  index: number
}

/** Whether a row that leaves can roll up: rowMotion's own test, asked before the row is gone. */
function rowsMove(): boolean {
  return typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function' && !prefersReducedMotion()
}

const key = (rows: readonly ReadoutRow[]) => rows.map((row) => row.id).join(',')

function rowIn(body: HTMLElement | null, id: number): HTMLTableRowElement | null {
  return body?.querySelector<HTMLTableRowElement>(`tr[data-account="${id}"]`) ?? null
}

/**
 * Net worth › Accounts: the comparison's selection, read out under the chart (2026-12-16 secondary tabs
 * spec §2). A head row — the count and Clear selection — then one row per selected account with its
 * swatch, the table's figures and a Remove button. Rows arrive and leave with the app's row motion
 * (rowMotion: growIn, collapseOut); a leaving row stays drawn, faded and unpressable, until its roll-up
 * is over. Hovering a row previews its line through the same chart link its table row uses.
 */
export default function ComparisonReadout({ rows, limit, changeHeader, onRemove, onClear, rowLink }: {
  rows: ReadoutRow[]
  limit: number
  /** The accounts table's change-percent header, word for word. */
  changeHeader: ReactNode
  onRemove: (id: number) => void
  onClear: () => void
  rowLink?: (id: number) => RowLink
}) {
  const headingId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const body = useRef<HTMLTableSectionElement>(null)
  // The rows as of the last render, so a row that just left can still be drawn while it rolls up.
  // Adjusted during render (the page's pattern), never from an effect. The snapshot is refreshed only
  // when the selection changes, by design: a row whose figures changed just before it was removed
  // rolls up showing the figures it had when the selection last changed (accepted for the 180ms exit).
  const [seen, setSeen] = useState({ key: key(rows), rows })
  const [leaving, setLeaving] = useState<Leaving[]>([])
  const nextKey = key(rows)
  if (nextKey !== seen.key) {
    const gone = seen.rows.flatMap((row, index) => (rows.some((r) => r.id === row.id) ? [] : [{ row, index }]))
    setSeen({ key: nextKey, rows })
    setLeaving((current) => [
      // A row picked again while it was still leaving is simply back.
      ...current.filter((entry) => !rows.some((r) => r.id === entry.row.id) && !gone.some((g) => g.row.id === entry.row.id)),
      ...(rowsMove() ? gone : []),
    ])
  }

  const shown: { row: ReadoutRow; gone: boolean }[] = rows.map((row) => ({ row, gone: false }))
  for (const entry of [...leaving].sort((a, b) => a.index - b.index)) {
    if (!shown.some((item) => item.row.id === entry.row.id)) {
      shown.splice(Math.min(entry.index, shown.length), 0, { row: entry.row, gone: true })
    }
  }

  // Rows rolling up (or held rolled up) on their way out, by account.
  const collapses = useRef(new Map<number, { collapse: RowCollapse; timer: number }>())
  // Arrivals unroll in the commit that draws them; the first paint has nothing to arrive from, and a
  // row picked again while it was leaving unrolls back from its own collapse (below) instead.
  const known = useRef<Set<number> | null>(null)
  // Where the caret goes once a Remove or Clear has been answered: the Remove now at that place,
  // else the one before it, else the heading — never <body>.
  const caret = useRef<number | 'head' | null>(null)
  useLayoutEffect(() => {
    const before = known.current
    const ids = nextKey === '' ? [] : nextKey.split(',').map(Number)
    known.current = new Set(ids)
    if (before !== null) {
      for (const id of ids) {
        const row = before.has(id) || collapses.current.has(id) ? null : rowIn(body.current, id)
        if (row !== null) growIn(row)
      }
    }
    const asked = caret.current
    if (asked === null) return
    caret.current = null
    const id = asked === 'head' ? undefined : ids[Math.min(asked, ids.length - 1)]
    const target = id === undefined ? null : rowIn(body.current, id)?.querySelector<HTMLButtonElement>('button')
    ;(target ?? heading.current)?.focus()
  }, [nextKey])

  // Departures roll up, the rows below gliding into their place, and leave once the glide is over.
  useLayoutEffect(() => {
    const held = collapses.current
    for (const [id, { collapse, timer }] of held) {
      if (leaving.some((entry) => entry.row.id === id)) continue
      // Gone for good, or picked again: either way the hold lets go (a row still standing unrolls).
      window.clearTimeout(timer)
      rowIn(body.current, id)?.removeAttribute('data-leaving')
      collapse.restore()
      held.delete(id)
    }
    for (const { row } of leaving) {
      const element = rowIn(body.current, row.id)
      if (element === null || held.has(row.id)) continue
      const collapse = collapseOut(element)
      element.setAttribute('data-leaving', '')
      const timer = window.setTimeout(() => {
        setLeaving((current) => current.filter((entry) => entry.row.id !== row.id))
      }, MOTION_MS.glide)
      held.set(row.id, { collapse, timer })
    }
  }, [leaving])
  useEffect(() => {
    const held = collapses.current
    return () => {
      for (const { timer } of held.values()) window.clearTimeout(timer)
    }
  }, [])

  return (
    <div className="networth-compare" role="group" aria-labelledby={headingId}>
      <div className="networth-compare-head">
        <h3 className="eyebrow" id={headingId} ref={heading} tabIndex={-1}>Accounts to compare</h3>
        <span role="status">{rows.length} of {limit} selected</span>
        {rows.length > 0 && (
          <button type="button" className="chip networth-compare-clear" onClick={() => { caret.current = 'head'; onClear() }}>
            Clear selection
          </button>
        )}
      </div>
      {shown.length === 0 ? (
        <p className="drill-hint">No accounts selected. Select a row or search to compare.</p>
      ) : (
        <table className="data-table" aria-labelledby={headingId}>
          <thead>
            <tr>
              <th>Account</th>
              <th className="num">Balance</th>
              <th className="num">Change ($)</th>
              <th className="num">{changeHeader}</th>
              <th><span className="visually-hidden">Remove</span></th>
            </tr>
          </thead>
          <tbody ref={body}>
            {shown.map(({ row, gone }) => {
              const index = rows.findIndex((r) => r.id === row.id)
              return (
                // A leaving row is drawn from its last figures (`seen`), and is inert: nothing in it
                // can be reached or pressed twice while it rolls up.
                <tr key={row.id} data-account={row.id} inert={gone} {...(gone || rowLink === undefined ? {} : rowLink(row.id))}>
                  <td className="networth-compare-name">
                    <span className="networth-drill-swatch" aria-hidden="true" style={{ background: row.color }} />
                    {row.name}
                  </td>
                  <td className="num" data-caption="Balance">{row.balance}</td>
                  <td className="num" data-caption="Change">{row.change}</td>
                  <td className="num">{row.pct}</td>
                  <td className="networth-compare-remove">
                    <button type="button" aria-label={`Remove ${row.name}`} title={`Remove ${row.name}`}
                      onClick={() => { caret.current = index; onRemove(row.id) }}>
                      <X size={13} aria-hidden="true" />
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </div>
  )
}
