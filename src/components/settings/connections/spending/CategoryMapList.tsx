import { ArrowRight, Route } from 'lucide-react'
import { useId, useState } from 'react'
import { errorDetail } from '../../../../api/client'
import { putCategoryMap, type CategoryMapIn, type CategoryMapRow } from '../../../../api/spendingFeed'
import type { CategoryOut } from '../../../../types/api'
import Disclosure from '../../../Disclosure'
import { flashElement } from '../../../feedback/reveal'
import { useLatest } from '../../../reorder/useLatest'
import { detailLabel, mapTitle } from './spendingWords'
import { useLatestSave } from './useLatestSave'

const ASK = 'ask'

/** The select's value for a row: `category:4`, `take_home`, `not_counted`, or `ask`. */
function valueOf(row: Pick<CategoryMapRow, 'target' | 'category_id'>): string {
  if (row.target === null) return ASK
  if (row.target === 'category') return `category:${row.category_id}`
  return row.target
}

/** What a value sends. Only the select's own option values arrive here. */
function bodyOf(value: string): CategoryMapIn {
  if (value === ASK) return { target: null, category_id: null }
  if (value === 'take_home' || value === 'not_counted') return { target: value, category_id: null }
  if (value.startsWith('category:')) return { target: 'category', category_id: Number(value.slice('category:'.length)) }
  throw new Error(`Not an option of the category list's select: ${value}`)
}

/** The rows under each primary, in the server's order (by primary, then by detailed code). */
function byPrimary(rows: readonly CategoryMapRow[]) {
  const groups: { primary: string; label: string; rows: CategoryMapRow[] }[] = []
  for (const row of rows) {
    const last = groups[groups.length - 1]
    if (last !== undefined && last.primary === row.primary) last.rows.push(row)
    else groups.push({ primary: row.primary, label: row.primary_label, rows: [row] })
  }
  return groups
}

/**
 * How Plaid's categories become yours (spending-from-transactions spec §10.3): one row per detailed
 * code the reader's own accounts have produced, under its primary in words — how many transactions
 * carry it, and where they go. The select holds the reader's active categories in order, then
 * take-home, not counted, and ask each time; a row still as the server suggested says so beside it
 * until the reader chooses, even the same value. Saved on change, one save per row at a time.
 */
export default function CategoryMapList({
  rows,
  categories,
  onSaved,
}: {
  rows: CategoryMapRow[]
  /** Every category, retired ones included: a row may still hold one. */
  categories: CategoryOut[]
  onSaved: (saved: CategoryMapRow) => void
}) {
  const saves = useLatestSave<string>()
  const [refusals, setRefusals] = useState<Readonly<Record<string, string>>>({})
  const latestRows = useLatest(rows)
  const refusalId = useId()
  const active = categories.filter((category) => category.is_active)
  const title = mapTitle(rows.length)

  const refuse = (pfc: string, sentence: string | null) =>
    setRefusals((current) => {
      const next = { ...current }
      if (sentence === null) delete next[pfc]
      else next[pfc] = sentence
      return next
    })

  const send = (pfc: string, element: HTMLSelectElement) => (value: string) => {
    refuse(pfc, null)
    return putCategoryMap(pfc, bodyOf(value))
      .then((saved) => {
        // A later selection can already be waiting behind this save.
        if (element.isConnected && element.value === valueOf(saved)) flashElement(element.closest('tr'))
        onSaved(saved)
        return valueOf(saved)
      })
      .catch((err: unknown) => {
        refuse(pfc, errorDetail(err))
        const held = latestRows.current.find((row) => row.pfc === pfc)
        return held === undefined ? value : valueOf(held)
      })
  }

  return (
    <Disclosure summary={<><Route size={17} aria-hidden="true" />{title}</>} className="connections-spending-part">
      <div className="settings-scroll" role="region" aria-label={title} tabIndex={0}>
        <table className="data-table connections-map-table" aria-label="How Plaid’s categories become yours">
          <thead>
            <tr>
              <th className="col-identity">Plaid’s category</th>
              <th className="num">Transactions</th>
              <th>Goes to</th>
            </tr>
          </thead>
          {byPrimary(rows).map((group) => (
            <tbody key={group.primary}>
              <tr className="accounts-group-row">
                <th scope="rowgroup" colSpan={3}>{group.label}</th>
              </tr>
              {group.rows.map((row) => {
                const stored = valueOf(row)
                const shown = saves.shown(row.pfc)
                const refusal = refusals[row.pfc] ?? null
                // A category the active list does not offer (retired, or gone) still shows as what it
                // is, so the select never claims a placement the server does not hold.
                const held =
                  row.target === 'category' && !active.some((category) => category.id === row.category_id)
                    ? (categories.find((category) => category.id === row.category_id)?.name ?? 'A removed category')
                    : null
                return (
                  <tr key={row.pfc} data-pfc={row.pfc}>
                    <td className="col-identity">{detailLabel(row)}</td>
                    <td className="num">
                      {row.transactions.toLocaleString('en-US')}
                      <span className="connections-phone-label" aria-hidden="true">
                        {row.transactions === 1 ? ' transaction' : ' transactions'}
                      </span>
                    </td>
                    <td className="connections-destination">
                      <ArrowRight size={16} aria-hidden="true" />
                      <span className="connections-fills">
                        <select
                          className="field-input"
                          data-ask={(shown ?? stored) === ASK || undefined}
                          aria-label={`Where Plaid’s ${row.label} goes`}
                          value={shown ?? stored}
                          // Never disabled: a save in flight keeps the select under the caret, and a
                          // change made meanwhile waits its turn.
                          aria-busy={shown !== undefined || undefined}
                          aria-invalid={refusal !== null || undefined}
                          aria-describedby={refusal !== null ? `${refusalId}-${row.pfc}` : undefined}
                          onChange={(event) =>
                            saves.choose(
                              row.pfc,
                              event.target.value,
                              send(row.pfc, event.currentTarget),
                              // A suggested row is saved even unchanged: choosing makes it the reader's.
                              row.chosen_by === 'you' && event.target.value === stored,
                            )
                          }
                        >
                          {held !== null && <option value={stored}>{held}</option>}
                          {active.map((category) => (
                            <option key={category.id} value={`category:${category.id}`}>{category.name}</option>
                          ))}
                          <option value="take_home">Take-home pay</option>
                          <option value="not_counted">Not counted</option>
                          <option value={ASK}>Ask me each time</option>
                        </select>
                        {row.chosen_by === 'suggested' && shown === undefined && (
                          <span className="settings-note">Suggested</span>
                        )}
                        {refusal !== null && (
                          <span id={`${refusalId}-${row.pfc}`} role="alert" className="save-status save-status-error">
                            {refusal}
                          </span>
                        )}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          ))}
        </table>
      </div>
    </Disclosure>
  )
}
