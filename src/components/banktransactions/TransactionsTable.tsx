import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  fetchBankTransactions,
  placeBankTransaction,
  removeBankTransaction,
  type BankTransaction,
  type BankTransactionsPage,
  type RuleOffer,
  type TransactionState,
  type TransactionsQuery,
} from '../../api/bankTransactions'
import { describeError, errorDetail } from '../../api/client'
import type { CategoryOut, PersonOut } from '../../types/api'
import { dayName } from '../../utils/timeWords'
import BusyButton from '../feedback/BusyButton'
import { useConfirm } from '../feedback/confirm'
import { useLatest } from '../reorder/useLatest'
import RowActions from '../RowActions'
import Feed from '../shell/Feed'
import Segmented from '../shell/Segmented'
import TableScroll from '../TableScroll'
import HandTransactionDialog from './HandTransactionDialog'
import {
  AUTOMATIC,
  accountWords,
  amountWords,
  decodeWhere,
  emptyWords,
  encodeWhere,
  filterOptions,
  howWords,
  movedWords,
  offerQuestion,
  perPerson,
  selectName,
  selectOptions,
  transactionName,
  type Where,
} from './placementWords'
import '../panels.css'
import './transactions.css'

/** The server's page; Show more asks for the next one. */
export const PAGE_SIZE = 200
/** The search box waits this long after the last keystroke before it asks. */
export const SEARCH_DEBOUNCE_MS = 300

export interface TransactionsTableProps {
  /** A first of month, 'YYYY-MM-01'. */
  month: string
  /** Every category; the active ones are offered. */
  categories: CategoryOut[]
  people: PersonOut[]
  state: TransactionState
  onState: (state: TransactionState) => void
  /** The removable category filter. */
  categoryId: number | null
  onCategoryId: (id: number | null) => void
  /** The removable take-home filter. */
  takeHome: boolean
  onTakeHome: (on: boolean) => void
  /** After every successful write. */
  onChanged?: () => void
  /** True while any write is on the wire, false once the last one has answered: a dialog holding the
   *  list keeps its close until then, so its opener learns of every write. */
  onWriting?: (writing: boolean) => void
  /** Every first page the list reads, so a parent can learn `first_month` / `last_month`. */
  onLoaded?: (page: BankTransactionsPage) => void
}

/** What shows under a row: the rule offer after a placement, or the row's last message. */
interface RowNote {
  undo?: { before: string; after: string; decided: boolean }
  offer?: { where: Where; offer: RuleOffer }
  message?: { text: string; tone: 'error' | 'info' }
}

/** The row's kebab: what the reader sees once the menu that held Edit and Remove has closed. */
function kebabOf(item: HTMLElement): HTMLElement {
  return item.closest('.row-actions-group')?.querySelector<HTMLElement>('[data-row-more]') ?? item
}

/** The rows a re-read answers, with the ones the reader wrote to this session kept where they were
 *  when the filter no longer lists them: a row placed out of "To place" stays in view with its offer
 *  until the filter, the search or the month changes. One added that the list does not show leads. */
function merge(previous: readonly BankTransaction[], next: readonly BankTransaction[], kept: ReadonlyMap<number, BankTransaction>): BankTransaction[] {
  const listed = new Set(next.map((row) => row.id))
  const out = [...next]
  const seen = new Set(previous.map((row) => row.id))
  previous.forEach((row, index) => {
    const own = kept.get(row.id)
    if (own === undefined || listed.has(row.id)) return
    let at = 0
    for (let i = index - 1; i >= 0; i -= 1) {
      const j = out.findIndex((candidate) => candidate.id === previous[i].id)
      if (j >= 0) {
        at = j + 1
        break
      }
    }
    out.splice(at, 0, own)
  })
  for (const [id, own] of kept) if (!seen.has(id) && !listed.has(id)) out.unshift(own)
  return out
}

function appendNew(previous: readonly BankTransaction[], more: readonly BankTransaction[]): BankTransaction[] {
  const have = new Set(previous.map((row) => row.id))
  return [...previous, ...more.filter((row) => !have.has(row.id))]
}

/**
 * The one transactions list (2026-12-17 spending from transactions spec §11.4, §12), in the Monthly
 * update's dialog and on the Spending page's Transactions view. It owns its reads (200 a page, Show more
 * appending the next), its search, its writes and its row-level messages; the filters are its parent's,
 * so the page can keep them in the URL. Each successful write re-reads the pages already shown, so the
 * counts and the placements are the server's.
 */
export default function TransactionsTable({
  month,
  categories,
  people,
  state,
  onState,
  categoryId,
  onCategoryId,
  takeHome,
  onTakeHome,
  onChanged,
  onWriting,
  onLoaded,
}: TransactionsTableProps) {
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [search])

  const query = useMemo<TransactionsQuery>(
    () => ({
      month,
      state,
      ...(categoryId !== null ? { categoryId } : {}),
      ...(takeHome ? { takeHome: true } : {}),
      ...(q !== '' ? { q } : {}),
    }),
    [month, state, categoryId, takeHome, q],
  )

  const [data, setData] = useState<BankTransactionsPage | null>(null)
  const [rows, setRows] = useState<BankTransaction[]>([])
  // How many of the server's rows are on screen: Show more's offset and a re-read's reach.
  const [loaded, setLoaded] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  const [more, setMore] = useState(false)
  const [notes, setNotes] = useState<Record<number, RowNote>>({})
  // The select's value while its save is on the wire or waiting: the reader's latest choice.
  const [shown, setShown] = useState<Record<number, string>>({})
  const [alwaysBusy, setAlwaysBusy] = useState<number | null>(null)
  const [editing, setEditing] = useState<BankTransaction | null>(null)
  // The rows written to since the filters last changed, as the server last answered them (see merge).
  const kept = useRef(new Map<number, BankTransaction>())
  // One placement per row on the wire, its Always included; the latest choice made meanwhile waits for it.
  const inFlight = useRef(new Set<number>())
  const waiting = useRef(new Map<number, string>())
  // Only the newest read may land.
  const seq = useRef(0)
  // What the list shows now, for writes that land later: the query, whether its first read has landed,
  // how many rows are on screen and whether Show more is on the wire. Kept by the reads and the effect,
  // never by a render, so a write sent under an earlier render still reads the current list.
  const live = useRef({ query, landed: false, reach: 0, more: false })
  const latest = useLatest({ onLoaded, onChanged, onWriting })
  // How many writes are on the wire; the parent hears only the edges.
  const writes = useRef(0)
  const writing = <T,>(work: Promise<T>): Promise<T> => {
    writes.current += 1
    if (writes.current === 1) latest.current.onWriting?.(true)
    return work.finally(() => {
      writes.current -= 1
      if (writes.current === 0) latest.current.onWriting?.(false)
    })
  }
  const ask = useConfirm()
  const offerId = useId()

  // A new query is a fresh list: busy from the render that asks it.
  const [asked, setAsked] = useState(query)
  if (asked !== query) {
    setAsked(query)
    setBusy(true)
  }

  const setReach = (reach: number) => {
    live.current.reach = reach
    setLoaded(reach)
  }

  /** Reads the first `reach` rows. Fresh: the list starts over; else what the reader wrote stays put. */
  const read = (current: TransactionsQuery, reach: number, fresh: boolean) => {
    const mine = ++seq.current
    const offsets: number[] = []
    for (let offset = 0; offset < Math.max(reach, 1); offset += PAGE_SIZE) offsets.push(offset)
    Promise.all(offsets.map((offset) => fetchBankTransactions({ ...current, limit: PAGE_SIZE, offset })))
      .then((pages) => {
        if (mine !== seq.current) return
        const items = pages.reduce<BankTransaction[]>((all, part) => appendNew(all, part.items), [])
        if (fresh) {
          kept.current = new Map()
          live.current.landed = true
          setNotes({})
          setRows(items)
        } else {
          const own = new Map(kept.current)
          setRows((previous) => merge(previous, items, own))
        }
        setReach(items.length)
        setData(pages[0])
        setError(null)
        latest.current.onLoaded?.(pages[0])
      })
      .catch((err: unknown) => {
        if (mine !== seq.current) return
        setError(describeError(err, 'the transactions'))
        // A list that never arrived leaves nothing of the one before it to act on.
        if (fresh) {
          kept.current = new Map()
          setNotes({})
          setRows([])
          setData(null)
          setReach(0)
        }
      })
      .finally(() => {
        if (mine === seq.current) setBusy(false)
      })
  }
  // The effect reads through the latest `read`, so only a new query asks again. The rows written to
  // under the last query are forgotten here, before its list is gone, not when the new one lands.
  const reader = useLatest(read)
  useEffect(() => {
    live.current = { query, landed: false, reach: 0, more: false }
    kept.current = new Map()
    reader.current(query, PAGE_SIZE, true)
  }, [query, reader])

  /** After a write: the list now shown, read again. Its first read not yet landed was asked before the
   *  write, so it is asked again; else the rows on screen, and the page Show more is fetching. */
  const refresh = () => {
    const now = live.current
    if (!now.landed) read(now.query, PAGE_SIZE, true)
    else read(now.query, now.reach + (now.more ? PAGE_SIZE : 0), false)
  }
  const changed = () => latest.current.onChanged?.()

  const showMore = () => {
    if (more) return
    setMore(true)
    const mine = seq.current
    const now = live.current
    now.more = true
    fetchBankTransactions({ ...now.query, limit: PAGE_SIZE, offset: now.reach })
      .then((next) => {
        if (mine !== seq.current) return
        setRows((previous) => appendNew(previous, next.items))
        setReach(now.reach + next.items.length)
        setData(next)
      })
      .catch((err: unknown) => {
        if (mine === seq.current) setError(describeError(err, 'the next transactions'))
      })
      .finally(() => {
        now.more = false
        setMore(false)
      })
  }

  const note = (id: number, value: RowNote | null) =>
    setNotes((current) => {
      const next = { ...current }
      if (value === null) delete next[id]
      else next[id] = value
      return next
    })
  const settle = (id: number) =>
    setShown((current) => {
      const next = { ...current }
      delete next[id]
      return next
    })
  /** The server's answer for a row; kept in view (see merge) only while the list it was written in is
   *  still the one shown. Says whether it is. */
  const replace = (saved: BankTransaction, sentUnder: TransactionsQuery) => {
    const here = live.current.query === sentUnder
    if (here) kept.current.set(saved.id, saved)
    setRows((current) => current.map((row) => (row.id === saved.id ? saved : row)))
    return here
  }

  const send = (row: BankTransaction, value: string, undoing = false) => {
    inFlight.current.add(row.id)
    const where = decodeWhere(value)
    const sentUnder = live.current.query
    writing(placeBankTransaction(row.id, { ...where, remember: false }))
      .then(({ transaction }) => {
        inFlight.current.delete(row.id)
        const here = replace(transaction, sentUnder)
        changed()
        const next = waiting.current.get(row.id)
        waiting.current.delete(row.id)
        if (next !== undefined && next !== value) {
          send(transaction, next)
          return
        }
        settle(row.id)
        // The offer stands for a placement the reader made, never for a choice cleared, and only in the
        // list it was made in.
        // Removing our decision re-applies the current rules. Repeating the old category
        // for an automatic row would accidentally pin that decision to the transaction.
        const before = row.decided || row.source === 'hand' ? encodeWhere(row.placement, true) : AUTOMATIC
        const after = encodeWhere(transaction.placement, true)
        const undo = before && !undoing && (row.decided !== transaction.decided || before !== after)
          ? { before, after, decided: transaction.decided } : undefined
        note(row.id, !here ? null : undoing ? { message: { text: 'Change undone.', tone: 'info' } } : {
          undo,
          offer: transaction.rule_offer !== null && where.target !== null ? { where, offer: transaction.rule_offer } : undefined,
        })
        refresh()
      })
      .catch((err: unknown) => {
        inFlight.current.delete(row.id)
        const next = waiting.current.get(row.id)
        waiting.current.delete(row.id)
        if (next !== undefined && next !== value && next !== encodeWhere(row.placement, perPerson(people))) {
          send(row, next)
          return
        }
        // Back to what the server holds, and why under the row.
        settle(row.id)
        if (live.current.query === sentUnder) note(row.id, { message: { text: errorDetail(err), tone: 'error' } })
      })
  }

  const choose = (row: BankTransaction, value: string) => {
    setShown((current) => ({ ...current, [row.id]: value }))
    // The row changed again: its offer and its last message go.
    note(row.id, null)
    if (inFlight.current.has(row.id)) {
      waiting.current.set(row.id, value)
      return
    }
    send(row, value)
  }

  const always = (row: BankTransaction, where: Where, offer: RuleOffer) => {
    if (alwaysBusy !== null) return
    setAlwaysBusy(row.id)
    inFlight.current.add(row.id)
    const sentUnder = live.current.query
    // A choice made for the row while the rule is on the wire goes next, after the rule's answer.
    const waited = () => {
      inFlight.current.delete(row.id)
      const next = waiting.current.get(row.id)
      waiting.current.delete(row.id)
      return next
    }
    writing(placeBankTransaction(row.id, { ...where, remember: true }))
      .then(({ transaction, also_placed }) => {
        const here = replace(transaction, sentUnder)
        changed()
        const next = waited()
        if (next !== undefined) {
          send(transaction, next)
          return
        }
        if (here) note(row.id, { message: { text: movedWords(offer.label, also_placed), tone: 'info' } })
        refresh()
      })
      .catch((err: unknown) => {
        const next = waited()
        if (next !== undefined) {
          send(row, next)
          return
        }
        if (live.current.query === sentUnder) note(row.id, { offer: { where, offer }, message: { text: errorDetail(err), tone: 'error' } })
      })
      .finally(() => setAlwaysBusy(null))
  }

  const remove = (row: BankTransaction, anchor: HTMLElement) => {
    void ask({
      anchor,
      title: 'Remove this transaction?',
      body: `${transactionName(row)}, ${dayName(row.spent_on)}, added by hand.`,
      confirmLabel: 'Remove transaction',
    }).then((yes) => {
      if (!yes) return
      const sentUnder = live.current.query
      writing(removeBankTransaction(row.id))
        .then(() => {
          kept.current.delete(row.id)
          setRows((current) => current.filter((candidate) => candidate.id !== row.id))
          if (live.current.query === sentUnder && live.current.landed) setReach(Math.max(0, live.current.reach - 1))
          changed()
          refresh()
        })
        .catch((err: unknown) => note(row.id, { message: { text: errorDetail(err), tone: 'error' } }))
    })
  }

  const onSaved = (saved: BankTransaction) => {
    note(saved.id, null)
    // Kept in view only in its own month: one that lands after the list moved to another is not carried over.
    if (saved.spent_on.slice(0, 7) === (live.current.query.month ?? '').slice(0, 7)) kept.current.set(saved.id, saved)
    changed()
    refresh()
  }

  const byPerson = perPerson(people)
  const filtered = state !== 'all' || categoryId !== null || takeHome || q !== ''
  const hasHand = rows.some((row) => row.source === 'hand')
  const columns = hasHand ? 5 : 4
  const categoryName = categoryId === null ? null : (categories.find((c) => c.id === categoryId)?.name ?? 'A removed category')

  return (
    <div className="txn-list">
      <div className="txn-tools">
        <Segmented
          variant="toggle"
          size="sm"
          ariaLabel="Show transactions"
          options={filterOptions(data?.counts ?? null)}
          value={state}
          onChange={onState}
        />
        <input
          type="search"
          className="field-input txn-search"
          aria-label="Search transactions"
          placeholder="Search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <HandTransactionDialog
          month={month}
          categories={categories}
          people={people}
          editing={editing}
          onEditEnd={() => setEditing(null)}
          onSaved={onSaved}
        />
      </div>
      {(categoryName !== null || takeHome) && (
        <div className="chip-row txn-filters">
          {categoryName !== null && (
            <button type="button" className="chip active" aria-label={`Remove the ${categoryName} filter`} onClick={() => onCategoryId(null)}>
              {categoryName} <span aria-hidden="true">×</span>
            </button>
          )}
          {takeHome && (
            <button type="button" className="chip active" aria-label="Remove the Take-home pay filter" onClick={() => onTakeHome(false)}>
              Take-home pay <span aria-hidden="true">×</span>
            </button>
          )}
        </div>
      )}
      <Feed
        data={data}
        error={error}
        busy={busy}
        staleNoun="the list"
        retry={() => {
          setBusy(true)
          read(query, Math.max(loaded, PAGE_SIZE), true)
        }}
        retryLabel="Retry"
        skeleton={{ height: 320, label: 'Loading transactions…' }}
      >
        {(current) =>
          rows.length === 0 ? (
            <p className="txn-empty">{emptyWords(month, filtered)}</p>
          ) : (
            <>
              <p className="txn-guide">Choose where a transaction goes to save a one-time correction. Choose “Always” to create a rule when offered.</p>
              <TableScroll label="Transactions" className="txn-scroll">
                <table className="data-table txn-table">
                  <thead>
                    <tr>
                      <th scope="col" className="txn-date">Date</th>
                      <th scope="col" className="col-identity">Description</th>
                      <th scope="col">Where it goes</th>
                      <th scope="col" className="num">Amount</th>
                      {hasHand && (
                        <th scope="col">
                          <span className="visually-hidden">Actions</span>
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => {
                      const how = howWords(row)
                      const amount = amountWords(row)
                      const name = transactionName(row)
                      const day = dayName(row.spent_on)
                      const rowName = `${name}, ${day}`
                      const placeable = row.placement.how !== 'account' && row.placement.how !== 'currency'
                      const rowNote = notes[row.id]
                      const undo = rowNote?.undo
                      const previous = undo && undo.after === encodeWhere(row.placement, true) && undo.decided === row.decided ? undo : null
                      const needs = row.placement.target === null && shown[row.id] === undefined
                      return (
                        <Fragment key={row.id}>
                          <tr className={needs ? 'txn-row txn-row-needs' : 'txn-row'}>
                            <td className="txn-date">{day}</td>
                            <td className="col-identity txn-what">
                              <span className="txn-name">{name}</span>
                              <span className="txn-meta">
                                <span className="txn-date-inline">{`${day} · `}</span>
                                {accountWords(row)}
                              </span>
                            </td>
                            <td className="txn-where">
                              {placeable && (
                                <select
                                  className="field-input"
                                  aria-label={selectName(row)}
                                  value={shown[row.id] ?? encodeWhere(row.placement, byPerson)}
                                  onChange={(event) => choose(row, event.target.value)}
                                >
                                  {selectOptions(row, categories, people).map((option) => (
                                    <option key={option.value} value={option.value} disabled={option.disabled}>
                                      {option.label}
                                    </option>
                                  ))}
                                </select>
                              )}
                              <span className={how.attention ? 'txn-how txn-how-attention' : 'txn-how'}>{how.text}</span>
                              {row.placement.how === 'account' && <a className="txn-exclusion" href="/connections#spending">Review account in Connections</a>}
                              {row.placement.how === 'currency' && <span className="txn-exclusion">Only USD purchases can be categorized.</span>}
                            </td>
                            <td className="num txn-amount">
                              {amount.sign}
                              {amount.figure}
                              {amount.incoming && <span className="visually-hidden"> in</span>}
                            </td>
                            {hasHand && (
                              <td className="row-actions">
                                {row.source === 'hand' && (
                                  // Edit is in the menu with Remove, not beside the kebab: this column is
                                  // pinned, and a primary's reserved space in it covered the amounts on a phone.
                                  <RowActions
                                    name={rowName}
                                    danger={
                                      <BusyButton
                                        type="button"
                                        className="button"
                                        aria-label={`Remove ${rowName}`}
                                        onClick={(event) => remove(row, kebabOf(event.currentTarget))}
                                      >
                                        Remove
                                      </BusyButton>
                                    }
                                  >
                                    <BusyButton
                                      type="button"
                                      className="button"
                                      aria-label={`Edit ${rowName}`}
                                      aria-haspopup="dialog"
                                      onClick={() => setEditing(row)}
                                    >
                                      Edit
                                    </BusyButton>
                                  </RowActions>
                                )}
                              </td>
                            )}
                          </tr>
                          {rowNote !== undefined && (rowNote.message || rowNote.offer || previous) && (
                            <tr className="txn-note-row">
                              <td colSpan={columns}>
                                {previous && placeable && <span className="txn-correction" role="status">
                                  {row.decided ? 'Saved for this transaction.' : 'Automatic placement restored.'}
                                  <button type="button" className="button" aria-label={`Undo change to ${rowName}`}
                                    disabled={alwaysBusy === row.id} onClick={e => {
                                      if (inFlight.current.has(row.id)) return
                                      e.currentTarget.closest('tr')?.previousElementSibling?.querySelector('select')?.focus({ preventScroll: true })
                                      note(row.id, null)
                                      send(row, previous.before, true)
                                    }}>Undo</button>
                                </span>}
                                {rowNote.offer !== undefined && (
                                  <span className="txn-offer" role="status">
                                    <span id={`${offerId}-offer-${row.id}`}>
                                      {offerQuestion(rowNote.offer.offer, rowNote.offer.where, categories, people)}
                                    </span>{' '}
                                    <BusyButton
                                      type="button"
                                      className="button"
                                      aria-describedby={`${offerId}-offer-${row.id}`}
                                      busy={alwaysBusy === row.id}
                                      inert={alwaysBusy !== null && alwaysBusy !== row.id}
                                      onClick={() => {
                                        const pending = rowNote.offer
                                        if (pending !== undefined) always(row, pending.where, pending.offer)
                                      }}
                                    >
                                      Always
                                    </BusyButton>
                                  </span>
                                )}
                                {rowNote.message !== undefined && (
                                  <span
                                    className={rowNote.message.tone === 'error' ? 'save-status save-status-error' : 'txn-moved'}
                                    role={rowNote.message.tone === 'error' ? 'alert' : 'status'}
                                  >
                                    {rowNote.message.text}
                                  </span>
                                )}
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      )
                    })}
                  </tbody>
                </table>
              </TableScroll>
              {loaded < current.total && (
                <div className="txn-more">
                  <BusyButton type="button" className="button" busy={more} onClick={showMore}>
                    Show more
                  </BusyButton>
                  <span className="txn-more-count">{`${loaded.toLocaleString('en-US')} of ${current.total.toLocaleString('en-US')}`}</span>
                </div>
              )}
            </>
          )
        }
      </Feed>
    </div>
  )
}
