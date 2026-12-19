import { useEffect, useRef, useState, type FocusEvent as ReactFocusEvent } from 'react'
import { Link } from 'react-router-dom'
import { Check, CircleAlert } from 'lucide-react'
import { errorDetail } from '../../api/client'
import { deleteTransaction } from '../../api/portfolio'
import {
  deletePosition,
  patchPosition,
  type PositionGroupOut,
  type PositionPatch,
  type PositionRowOut,
  type PositionsOut,
} from '../../api/positions'
import type { SecurityOut } from '../../types/api'
import { formatCurrency, formatInstantDate, formatShares } from '../../utils/format'
import BusyButton from '../feedback/BusyButton'
import { useDeleteWithUndo } from '../feedback/useDeleteWithUndo'
import InfoHint from '../InfoHint'
import { useLatest } from '../reorder/useLatest'
import { useRequestCount } from '../reorder/useRequestCount'
import RowActions from '../RowActions'
import { FeedBanner } from '../shell/Feed'
import TableScroll from '../TableScroll'
import { revealInBox } from '../tableScrollDom'
import { useToast } from '../ToastProvider'
import EditPositionDialog from './EditPositionDialog'
import PositionChanges from './PositionChanges'
import {
  costFollow,
  costSourceLine,
  countWords,
  hasOwnFigure,
  headingStatus,
  isSingleUndatedBuy,
  nameLines,
  noteLines,
  ownTag,
  reviewPath,
  rowLabel,
  sharesFollow,
  sharesLines,
} from './positionWords'
import TypedPositionDialog, { type TypedPositionTarget } from './TypedPositionDialog'
import './portfolio.css'
import './positions.css'

/** Filter by source (§10.1). */
type SourceFilter = '' | 'linked' | 'typed' | 'own'

const SOURCE_FILTERS: { value: SourceFilter; label: string }[] = [
  { value: '', label: 'All positions' },
  { value: 'linked', label: 'Up to date from a brokerage' },
  { value: 'typed', label: 'Typed by you' },
  { value: 'own', label: 'With a figure of yours' },
]

const COLUMNS = 7

/**
 * Portfolio › Manage › Positions (2026-12-18 portfolio positions spec §10.1): one line per holding,
 * grouped by Portfolio account, each account's heading frozen under the column header while its lines
 * scroll. A linked account follows its brokerage at every read; the reader can set a figure of their
 * own, leave a holding off the page, or show a plan fund as a public one (EditPositionDialog). A typed
 * account's lines are its folded ledger: one undated buy is edited here (TypedPositionDialog), anything
 * else on Transactions. Nothing here works out a figure: every number is the server's.
 */
export default function PositionsPanel({
  positions,
  error = null,
  securities,
  accounts = null,
  primaryName = null,
  reloading = false,
  onChanged,
  onShowTransactions,
}: {
  /** Null while the page has none: its first load, or a load whose positions read failed. */
  positions: PositionsOut | null
  /** Why the positions could not be read, with the page's reload as the retry. */
  error?: string | null
  securities: SecurityOut[]
  /** The Portfolio account labels, for the add dialog's Account box; null while unknown. */
  accounts?: string[] | null
  primaryName?: string | null
  /** The page is revalidating what it shows: the lines' actions wait. */
  reloading?: boolean
  /** The page's reload, after every write. */
  onChanged: () => void | Promise<void>
  /** Opens the Transactions tab: a typed line backed by dated trades is edited there. */
  onShowTransactions: () => void
}) {
  const [query, setQuery] = useState('')
  const [account, setAccount] = useState('')
  const [source, setSource] = useState<SourceFilter>('')
  // The open dialogs, by the line's key: the row is read from the newest positions at every render, so
  // a reload under an open dialog shows the server's figures, and a line that went closes it.
  const [editing, setEditing] = useState<string | null>(null)
  const [typed, setTyped] = useState<TypedPositionTarget | null>(null)
  // A dialog mounts once its target exists; `open` is the flag the Dialog closes on, so a save's
  // close runs the dialog's exit with its Saved beat rather than an unmount.
  const [editOpen, setEditOpen] = useState(false)
  const [typedOpen, setTypedOpen] = useState(false)
  const returnTo = useRef<HTMLElement | null>(null)
  const sectionRef = useRef<HTMLElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const { busy, track } = useRequestCount()
  const toast = useToast()
  const deleteWithUndo = useDeleteWithUndo()
  // The page's reload as it stands when an answer lands, not as it stood when the request went out
  // (TransactionsPanel's rule): a scope switch meanwhile must not reload the old scope.
  const onChangedRef = useLatest(onChanged)
  const locked = busy || reloading

  const groups = positions?.groups ?? []
  const search = query.trim().toLowerCase()
  const filtering = account !== '' || source !== '' || search !== ''
  const resetFilters = () => {
    setQuery('')
    setAccount('')
    setSource('')
  }
  const matches = (row: PositionRowOut, group: PositionGroupOut) =>
    (account === '' || group.account === account) &&
    (source === '' ||
      (source === 'linked' && row.kind === 'linked') ||
      (source === 'typed' && row.kind === 'typed') ||
      (source === 'own' && hasOwnFigure(row))) &&
    (search === '' ||
      [row.ticker, row.name, row.stands_for?.symbol, row.stands_for?.name].some((value) => value?.toLowerCase().includes(search)))
  const shown = groups
    .map((group) => ({ group, rows: group.rows.filter((row) => matches(row, group)) }))
    .filter(({ group, rows }) => rows.length > 0 || (!filtering && group.rows.length === 0))
  const total = groups.reduce((sum, group) => sum + group.rows.length, 0)
  const visible = shown.reduce((sum, { rows }) => sum + rows.length, 0)
  const accountNames = groups.map((group) => group.account)

  const findRow = (key: string | null) => {
    if (key === null) return null
    for (const group of groups) {
      const row = group.rows.find((candidate) => candidate.key === key)
      if (row !== undefined) return { group, row }
    }
    return null
  }
  const edited = findRow(editing)
  // The line went (removed, or no longer in this scope): its dialog goes with it.
  if (editing !== null && edited === null && positions !== null) setEditing(null)

  const rowElement = (key: string) =>
    sectionRef.current?.querySelector<HTMLElement>(`tr[data-position-key="${key}"]`) ?? null

  const opener = (event: { currentTarget: HTMLElement }) => {
    returnTo.current = event.currentTarget
  }
  // A menu item is hidden once chosen (RowActions hands the caret to the row's kebab first): the dialog
  // it opens gives the caret back to that kebab.
  const openerInMenu = (row: PositionRowOut) => {
    returnTo.current = rowElement(row.key)?.querySelector<HTMLElement>('[data-row-more]') ?? null
  }
  const openEdit = (row: PositionRowOut) => {
    setEditing(row.key)
    setEditOpen(true)
  }

  /** One PATCH from a line's own controls (follow again, leave off, put back). */
  const patch = (row: PositionRowOut, body: PositionPatch, done: string) => {
    if (row.position_id === null || locked) return
    const id = row.position_id
    void track(() =>
      patchPosition(id, body).then(
        () => {
          toast.success(done)
          return onChangedRef.current()
        },
        // A busy read (409 sync_busy) and a refusal (422) each say why in a sentence of their own.
        (err: unknown) => toast.error(errorDetail(err)),
      ),
    )
  }

  const remove = (row: PositionRowOut, group: PositionGroupOut) => {
    if (row.position_id === null || locked) return
    const id = row.position_id
    void track(() =>
      deletePosition(id).then(
        () => {
          toast.success(`Removed ${rowLabel(row)} from ${group.account}.`)
          return onChangedRef.current()
        },
        (err: unknown) => toast.error(errorDetail(err)),
      ),
    )
  }

  const removeTyped = (row: PositionRowOut, group: PositionGroupOut, neighbour: PositionRowOut | undefined) => {
    const [txn] = row.transactions
    if (txn === undefined || locked) return
    void track(() =>
      deleteWithUndo({
        name: `the ${rowLabel(row)} position in ${group.account}`,
        row: rowElement(row.key),
        request: () => deleteTransaction(txn.id),
        onDeleted: () => onChangedRef.current(),
        onRestored: () => track(() => Promise.resolve(onChangedRef.current())),
        restoredRow: () => rowElement(row.key),
        focusAfter: () =>
          (neighbour === undefined ? null : rowElement(neighbour.key)?.querySelector<HTMLButtonElement>('[data-row-more]')) ??
          sectionRef.current?.querySelector<HTMLButtonElement>('.form-add') ??
          null,
      }),
    )
  }

  const openTyped = (target: TypedPositionTarget) => {
    setTyped(target)
    setTypedOpen(true)
  }

  // Passed account bands stack at one offset — a table's sticky cells pin against the whole table —
  // so the newest one passed covers the rest (DividendsPanel's month lines). A Tab onto a band's link
  // hidden under a later band first scrolls the box until that account starts under the column header;
  // a Tab onto a line hidden under a band brings the line out from under it. Only for the keyboard's
  // own walk: focus handed back by a closing dialog or a window switch leaves the box where it is.
  const lastKeyTab = useRef(false)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      lastKeyTab.current = event.key === 'Tab'
    }
    const onPointer = () => {
      lastKeyTab.current = false
    }
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onPointer, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onPointer, true)
    }
  }, [])
  const walked = (event: ReactFocusEvent) => event.relatedTarget !== null && lastKeyTab.current
  const uncoverGroup = (body: HTMLElement | null) => {
    const box = boxRef.current
    if (box === null || body === null) return
    const head = parseFloat(box.style.getPropertyValue('--table-head-h')) || 0
    const bandTop = box.getBoundingClientRect().top + box.clientTop + head
    const top = body.getBoundingClientRect().top
    if (top < bandTop - 1) box.scrollTop -= bandTop - top
  }
  const onBandFocus = (event: ReactFocusEvent<HTMLElement>) => {
    if (!walked(event)) return
    const band = event.currentTarget.closest('tr')?.querySelector<HTMLElement>(':scope > th')
    const next = band?.closest('tbody')?.nextElementSibling?.querySelector<HTMLElement>('.position-account-row > th')
    if (!band || !next || next.getBoundingClientRect().top >= band.getBoundingClientRect().bottom - 1) return
    uncoverGroup(band.closest('tbody'))
  }
  const onLineFocus = (event: ReactFocusEvent<HTMLTableRowElement>) => {
    const box = boxRef.current
    if (box === null || !walked(event)) return
    const band = event.currentTarget.closest('tbody')?.querySelector<HTMLElement>('.position-account-row > th')
    revealInBox(box, event.currentTarget, band?.getBoundingClientRect().height ?? 0)
  }

  /** A figure of the reader's under its column: the tag, what it would follow, and the way back. */
  const ownFigure = (row: PositionRowOut, group: PositionGroupOut, which: 'shares' | 'cost') => {
    const figure = which === 'shares' ? row.own_shares : row.own_cost
    if (figure === null) return null
    const follows = row.follows
    const who = which === 'shares' ? sharesFollow(row, group.link) : (costFollow(row, group.link) ?? 'no cost')
    const would =
      follows === null ? null : which === 'shares' ? formatShares(follows.shares) : formatCurrency(follows.avg_cost)
    const label = rowLabel(row)
    return (
      <span className="position-own">
        <span className="position-tag">{ownTag(figure)}</span>
        {would !== null && <span className="position-sub">{`${who}: ${would}`}</span>}
        <BusyButton
          type="button"
          className="position-follow-again"
          inert={locked}
          aria-label={`Follow ${who} again for the ${label} ${which === 'shares' ? 'share count' : 'average cost'} in ${group.account}`}
          onClick={() =>
            patch(
              row,
              which === 'shares' ? { shares: { mode: 'follow' } } : { cost: { mode: 'follow' } },
              `${label} follows ${who} again.`,
            )
          }
        >
          follow again
        </BusyButton>
      </span>
    )
  }

  const linkedActions = (row: PositionRowOut, group: PositionGroupOut) => {
    const label = rowLabel(row)
    return (
      <RowActions
        name={`${label} in ${group.account}`}
        locked={locked}
        primary={
          <BusyButton
            type="button"
            className="button"
            data-edit
            aria-haspopup="dialog"
            aria-label={`Edit ${label} in ${group.account}`}
            inert={locked}
            onClick={(event) => {
              opener(event)
              openEdit(row)
            }}
          >
            Edit
          </BusyButton>
        }
        danger={
          row.missing_since !== null ? (
            <BusyButton
              type="button"
              className="button"
              data-delete
              aria-label={`Remove ${label} from ${group.account}`}
              inert={locked}
              onClick={() => remove(row, group)}
            >
              Remove
            </BusyButton>
          ) : null
        }
      >
        {row.left_off ? (
          <BusyButton
            type="button"
            className="button"
            inert={locked}
            aria-label={`Put ${label} in ${group.account} back on the page`}
            onClick={() => patch(row, { left_off: false }, `${label} is back on the page.`)}
          >
            Put it back on the page
          </BusyButton>
        ) : (
          <BusyButton
            type="button"
            className="button"
            inert={locked}
            aria-label={`Leave ${label} in ${group.account} off the page`}
            onClick={() => patch(row, { left_off: true }, `${label} is left off the page.`)}
          >
            Leave it off the page
          </BusyButton>
        )}
      </RowActions>
    )
  }

  const typedActions = (row: PositionRowOut, group: PositionGroupOut, neighbour: PositionRowOut | undefined) => {
    const label = rowLabel(row)
    if (!isSingleUndatedBuy(row)) {
      // Dated trades replay in order to make the line's figures: they are edited one by one on the ledger.
      return (
        <RowActions
          name={`${label} in ${group.account}`}
          locked={locked}
          primary={
            <BusyButton
              type="button"
              className="button"
              data-edit
              aria-label={`Open the ${label} trades in ${group.account} on Transactions`}
              inert={locked}
              onClick={onShowTransactions}
            >
              Transactions
            </BusyButton>
          }
        />
      )
    }
    const [txn] = row.transactions
    const seed = {
      security_id: txn.security_id,
      account: group.account,
      shares: row.shares ?? txn.shares,
      avg_cost: row.avg_cost ?? txn.price,
    }
    return (
      <RowActions
        name={`${label} in ${group.account}`}
        locked={locked}
        primary={
          <BusyButton
            type="button"
            className="button"
            data-edit
            aria-haspopup="dialog"
            aria-label={`Edit ${label} in ${group.account}`}
            inert={locked}
            onClick={(event) => {
              opener(event)
              openTyped({ mode: 'edit', txn, ticker: label, avg_cost: row.avg_cost ?? txn.price })
            }}
          >
            Edit
          </BusyButton>
        }
        danger={
          <BusyButton
            type="button"
            className="button"
            data-delete
            aria-label={`Delete ${label} in ${group.account}`}
            inert={locked}
            onClick={() => removeTyped(row, group, neighbour)}
          >
            Delete
          </BusyButton>
        }
      >
        <BusyButton
          type="button"
          className="button"
          aria-haspopup="dialog"
          aria-label={`Duplicate ${label} in ${group.account} as new`}
          inert={locked}
          onClick={() => {
            openerInMenu(row)
            openTyped({ mode: 'add', seed })
          }}
        >
          Duplicate as new
        </BusyButton>
      </RowActions>
    )
  }

  const line = (row: PositionRowOut, group: PositionGroupOut, neighbour: PositionRowOut | undefined) => {
    const linked = row.kind === 'linked'
    const under = linked ? nameLines(row, group.link) : []
    const sharesUnder = linked ? sharesLines(row, group.link) : []
    const costUnder = linked && row.own_cost === null ? costSourceLine(row) : null
    // A line left off the page has no ledger row, so the server sends no figures for it: it shows what
    // it would hold, dimmed with the rest of the line, so the reader sees what putting it back brings.
    const shown =
      row.left_off && row.shares === null && row.follows !== null
        ? { shares: row.follows.shares, avg_cost: row.follows.avg_cost, cost_basis: row.follows.cost }
        : row
    return (
      <tr
        key={row.key}
        data-position-key={row.key}
        className={row.left_off ? 'position-row is-left-off' : 'position-row'}
        onFocus={onLineFocus}
      >
        <td>{row.ticker ?? '—'}</td>
        <td>
          {row.name ?? ''}
          {under.map((text) => (
            <span key={text} className="position-sub">{text}</span>
          ))}
        </td>
        <td className="num">
          {formatShares(shown.shares)}
          {sharesUnder.map((text) => (
            <span key={text} className="position-sub">{text}</span>
          ))}
          {ownFigure(row, group, 'shares')}
        </td>
        <td className="num">
          {formatCurrency(shown.avg_cost)}
          {costUnder !== null && <span className="position-sub">{costUnder}</span>}
          {ownFigure(row, group, 'cost')}
        </td>
        <td className="num">{formatCurrency(shown.cost_basis)}</td>
        <td>
          {row.last_change === null ? (
            '—'
          ) : (
            <>
              {row.last_change.text}
              <span className="position-sub">
                {row.last_change.detail === null ? '' : `${row.last_change.detail} · `}
                {formatInstantDate(row.last_change.at)}
              </span>
            </>
          )}
        </td>
        <td className="row-actions">
          {linked ? linkedActions(row, group) : typedActions(row, group, neighbour)}
        </td>
      </tr>
    )
  }

  const band = (group: PositionGroupOut) => {
    const status = headingStatus(group.link)
    return (
      <tr className="position-account-row">
        <th scope="rowgroup" colSpan={COLUMNS - 1}>
          <span className="position-account-head">
            <span className="position-account-name">{group.account}</span>
            <span className="position-status" data-tone={status.tone}>
              {status.tone === 'ok' && <Check size={14} aria-hidden="true" className="position-status-mark" />}
              {status.tone === 'warn' && <CircleAlert size={14} aria-hidden="true" className="position-status-mark" />}
              <span>
                {status.text}
                {status.when !== null && ` · ${status.when}`}
              </span>
            </span>
            <span className="position-account-count">{countWords(group)}</span>
          </span>
        </th>
        <td>
          {group.link === null ? (
            <Link className="button" to="/connections" onFocus={onBandFocus} aria-label={`Link an account to keep ${group.account} up to date`}>
              Link an account
            </Link>
          ) : (
            <Link className="button" to={reviewPath(group.link)} onFocus={onBandFocus} aria-label={`Review the link that keeps ${group.account} up to date`}>
              Review link
            </Link>
          )}
        </td>
      </tr>
    )
  }

  return (
    <>
      <section className="card positions-card" ref={sectionRef}>
        <h2 className="eyebrow">
          Positions
          <InfoHint text="Every holding in each account, with its shares and cost basis. A linked account is kept up to date from its brokerage; set one up on Connections." />
        </h2>
        <FeedBanner error={error} retry={() => void onChangedRef.current()} retryLabel="Retry loading the positions" />
        {total > 0 && (
          <div className="trade-filters">
            <input
              className="field-input"
              type="search"
              aria-label="Search positions"
              placeholder="Find a ticker or name"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <select className="field-input" aria-label="Filter by account" value={account} onChange={(event) => setAccount(event.target.value)}>
              <option value="">All accounts</option>
              {account !== '' && !accountNames.includes(account) && <option>{account}</option>}
              {accountNames.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
            <select
              className="field-input"
              aria-label="Filter by source"
              value={source}
              onChange={(event) => setSource(event.target.value as SourceFilter)}
            >
              {SOURCE_FILTERS.map((filter) => (
                <option key={filter.value} value={filter.value}>{filter.label}</option>
              ))}
            </select>
            <span className="drill-hint" aria-live="polite">{visible} of {total} positions</span>
            {filtering && <button className="button" type="button" onClick={resetFilters}>Clear filters</button>}
          </div>
        )}
        <p className="drill-hint">
          One line per holding in each account. A linked account follows its brokerage at every read; a figure you set
          yourself lasts until the 1st of next month, unless you keep it.
        </p>
        {positions !== null && groups.length === 0 && (
          <p className="empty-note">No positions yet. Add one below, or link a brokerage account on Connections.</p>
        )}
        {positions !== null && groups.length > 0 && shown.length === 0 && (
          <p className="empty-note">No positions match these filters.</p>
        )}
        {shown.length > 0 && (
          <TableScroll className="positions-scroll" label="Positions table" ref={boxRef}>
            <table className="port-table positions-table">
              <thead>
                <tr>
                  <th scope="col">Ticker</th>
                  <th scope="col">Name</th>
                  <th scope="col" className="num">Shares</th>
                  <th scope="col" className="num">Avg cost</th>
                  <th scope="col" className="num">Cost basis</th>
                  <th scope="col">Last change</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              {shown.map(({ group, rows }) => {
                const notes = noteLines(group)
                return (
                  // One row group per account inside ONE table: the columns line up down the whole list.
                  <tbody key={group.portfolio_account_id} data-account={group.account}>
                    {band(group)}
                    {notes.length > 0 && (
                      <tr className="position-note-row">
                        <td colSpan={COLUMNS}>
                          {notes.map((text) => (
                            <p key={text}>{text}</p>
                          ))}
                        </td>
                      </tr>
                    )}
                    {rows.map((row, index) => line(row, group, rows[index + 1] ?? rows[index - 1]))}
                  </tbody>
                )
              })}
            </table>
          </TableScroll>
        )}
        <div className="form-add-row">
          <button
            type="button"
            className="button form-add"
            aria-haspopup="dialog"
            onClick={(event) => {
              opener(event)
              openTyped({ mode: 'add' })
            }}
          >
            + Add position
          </button>
        </div>
      </section>
      {positions !== null && positions.changes.length > 0 && <PositionChanges changes={positions.changes} />}
      {edited !== null && (
        <EditPositionDialog
          open={editOpen}
          row={edited.row}
          group={edited.group}
          securities={securities}
          returnTo={returnTo}
          onClose={() => setEditOpen(false)}
          onSaved={() => onChangedRef.current()}
        />
      )}
      {typed !== null && (
        <TypedPositionDialog
          open={typedOpen}
          target={typed}
          securities={securities}
          accounts={accounts}
          primaryName={primaryName}
          returnTo={returnTo}
          onClose={() => setTypedOpen(false)}
          onSaved={() => onChangedRef.current()}
        />
      )}
    </>
  )
}
