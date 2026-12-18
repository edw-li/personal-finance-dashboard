import { ChartColumn } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { describeError } from '../../../../api/client'
import { fetchSpendingCompare, type CompareMonth } from '../../../../api/spendingFeed'
import type { CategoryOut } from '../../../../types/api'
import { formatMonth } from '../../../../utils/format'
import Disclosure from '../../../Disclosure'
import Feed from '../../../shell/Feed'
import { compareCell, compareDifference, compareNote, compareTitle } from './spendingWords'

/** The categories any month lists, in the reader's list order; one the list no longer has comes last. */
function rowsOf(months: readonly CompareMonth[], categories: readonly CategoryOut[]): { id: number; name: string }[] {
  const ids = new Set(months.flatMap((month) => month.rows.map((row) => row.category_id)))
  const ordered = [...categories]
    .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
    .filter((category) => ids.has(category.id))
    .map((category) => ({ id: category.id, name: category.name }))
  const known = new Set(ordered.map((row) => row.id))
  const gone = [...ids].filter((id) => !known.has(id)).sort((a, b) => a - b)
  return [...ordered, ...gone.map((id) => ({ id, name: 'A removed category' }))]
}

/** One cell: entered over from transactions, a difference of more than a dollar in heavier type AND
 *  said in words for a screen reader — never colour alone. */
function Cell({ entered, fromTransactions }: { entered: string | null; fromTransactions: string | null }) {
  const [manual, feed] = compareCell(entered, fromTransactions)
  const difference = compareDifference(entered, fromTransactions)
  return (
    <>
      <span className={difference === null ? undefined : 'connections-compare-differs'}>
        <span>{manual}</span>
        <span className="visually-hidden"> / </span>
        <span className="connections-from-feed">{feed}</span>
      </span>
      {difference !== null && (
        <span className="connections-gap"><span className="visually-hidden">, </span>differs by {difference}</span>
      )}
    </>
  )
}

/**
 * How it compares with what you entered (spending-from-transactions spec §10.5): the last six ended
 * months that have entered spending, a column each, and per category what was entered beside what the
 * transactions come to. Read on first opening, never before; it writes nothing. This is how the reader
 * judges the category list before trusting a month the dashboard filled.
 *
 * `version` names what the figures depend on: the card bumps it after each of its own writes (a
 * switch, a list row, a removed rule) and when the page reads it again. A comparison read for an
 * older version is read again at once while it is open, or on its next opening while it is closed;
 * the figures it has stay on screen until the new ones land.
 */
export default function CompareTable({ categories, version }: { categories: CategoryOut[]; version: string }) {
  const [months, setMonths] = useState<CompareMonth[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  // True until the first answer: the ghost shows on the first opening, and only then.
  const [busy, setBusy] = useState(true)
  const [open, setOpen] = useState(false)
  const seq = useRef(0)
  // The version the last read was asked for; null before the first.
  const readFor = useRef<string | null>(null)

  // Sets no state before its answer, so the effect below may start it. `asked` is the version the
  // read is for.
  const read = (asked: string) => {
    const current = ++seq.current
    readFor.current = asked
    fetchSpendingCompare(6)
      .then((answer) => {
        if (current !== seq.current) return
        setMonths(answer.months)
        setError(null)
      })
      .catch((err: unknown) => {
        if (current === seq.current) setError(describeError(err, 'the comparison'))
      })
      .finally(() => {
        if (current === seq.current) setBusy(false)
      })
  }

  useEffect(() => {
    if (open && readFor.current !== version) read(version)
    // `read` is a plain function over stable setters (house idiom): opening and the version are the triggers.
  }, [open, version])

  return (
    <Disclosure summary={<><ChartColumn size={17} aria-hidden="true" />{compareTitle}</>} className="connections-spending-part connections-compare" onToggle={setOpen}>
      <Feed
        data={months}
        error={error}
        busy={busy}
        staleNoun="the comparison"
        retry={() => {
          setBusy(true)
          read(version)
        }}
        retryLabel="Retry the comparison"
        skeleton={{ height: 160, label: 'Loading the comparison' }}
      >
        {(loaded) =>
          loaded.length === 0 ? (
            <p className="settings-note">No ended month has spending you entered yet, so there is nothing to compare.</p>
          ) : (
            <>
              <p className="settings-note">
                {compareNote(loaded.find((month) => month.covered_from !== null)?.covered_from ?? null)}
              </p>
              <div className="settings-scroll" role="region" aria-label={compareTitle} tabIndex={0}>
                <table className="data-table connections-compare-table" aria-label="Entered and from transactions, by month">
                  <caption>
                    <span className="connections-legend">
                      <span><b>Top</b> Entered</span>
                      <span><b>Below</b> From transactions</span>
                      <span>Differences over $1</span>
                    </span>
                  </caption>
                  <thead>
                    <tr>
                      <th className="col-identity" scope="col">Category</th>
                      {loaded.map((month) => (
                        <th key={month.month} scope="col" className="num">{formatMonth(month.month)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rowsOf(loaded, categories).map((category) => (
                      <tr key={category.id}>
                        <th scope="row" className="col-identity">{category.name}</th>
                        {loaded.map((month) => {
                          const row = month.rows.find((candidate) => candidate.category_id === category.id)
                          return (
                            <td key={month.month} className="num">
                              {row === undefined ? '—' : <Cell entered={row.entered} fromTransactions={row.feed} />}
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row" className="col-identity">Total</th>
                      {loaded.map((month) => (
                        <td key={month.month} className="num">
                          <Cell entered={month.entered_total} fromTransactions={month.feed_total} />
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                </table>
              </div>
            </>
          )
        }
      </Feed>
    </Disclosure>
  )
}
