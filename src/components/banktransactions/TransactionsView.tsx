import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Link } from 'react-router-dom'
import { fetchBankTransactions, type BankTransactionsPage, type TransactionState } from '../../api/bankTransactions'
import { describeError } from '../../api/client'
import { fetchHousehold } from '../../api/household'
import type { CategoryOut, PersonOut } from '../../types/api'
import { addMonths } from '../../utils/months'
import BusyButton from '../feedback/BusyButton'
import { SkeletonCard } from '../PageSkeleton'
import { FeedBanner } from '../shell/Feed'
import { NO_TRANSACTIONS, monthHeading, updateLinkWords } from './placementWords'
import TransactionsTable from './TransactionsTable'
import './transactions.css'

/** The months that hold any transaction; both null when none is stored. */
interface Bounds {
  first: string | null
  last: string | null
}

const boundsOf = (page: BankTransactionsPage): Bounds => ({ first: page.first_month, last: page.last_month })

/**
 * The Spending page's Transactions view (2026-12-17 spending from transactions spec §12): a month
 * stepper bounded by the first and last months that have a transaction, the one list, and a line that
 * sends the month's amounts back to the Monthly update. The month and the filters are the page's (its
 * URL); with no month there, the server names the newest one and the address is left alone. The view
 * writes only placements.
 */
export default function TransactionsView({
  month,
  onMonth,
  state,
  onState,
  categoryId,
  onCategoryId,
  categories,
}: {
  /** The address's month, 'YYYY-MM-01', or null for the newest month that has a transaction. */
  month: string | null
  onMonth: (month: string) => void
  state: TransactionState
  onState: (state: TransactionState) => void
  categoryId: number | null
  onCategoryId: (id: number | null) => void
  /** Every category, as the page already holds them. */
  categories: CategoryOut[]
}) {
  // The household's people: take-home is placed for one of them, so the list waits for them. A failure
  // says so with a retry, never a take-home with nobody to place it for.
  const [people, setPeople] = useState<PersonOut[] | null>(null)
  const [householdError, setHouseholdError] = useState<string | null>(null)
  const [householdAttempt, setHouseholdAttempt] = useState(0)
  useEffect(() => {
    fetchHousehold()
      .then((household) => {
        setPeople(household.people)
        setHouseholdError(null)
      })
      .catch((err: unknown) => setHouseholdError(describeError(err, 'the household')))
  }, [householdAttempt])

  // From the probe, then from every first page the list reads.
  const [bounds, setBounds] = useState<Bounds | null>(null)
  // With no month in the address, one small read asks the server for the newest.
  const [probe, setProbe] = useState<BankTransactionsPage | null>(null)
  const [probeError, setProbeError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const probing = month === null && probe === null
  useEffect(() => {
    if (!probing) return
    fetchBankTransactions({ limit: 1 })
      .then((answer) => {
        setProbe(answer)
        setBounds(boundsOf(answer))
        setProbeError(null)
      })
      .catch((err: unknown) => setProbeError(describeError(err, 'the transactions')))
  }, [probing, attempt])

  const shown = month ?? probe?.month ?? null
  const empty = bounds !== null && bounds.first === null
  // A take-home filter has no place in this view's address (spec §12 names ?state= and ?category=).
  const [takeHome, setTakeHome] = useState(false)

  if (empty) {
    return (
      <section className="card span-12 spending-transactions">
        <h2 className="eyebrow">Transactions</h2>
        <p className="txn-empty">
          {NO_TRANSACTIONS.line} <Link to={NO_TRANSACTIONS.href}>{NO_TRANSACTIONS.link}</Link>
        </p>
      </section>
    )
  }

  const atFirst = shown === null || bounds === null || bounds.first === null || shown <= bounds.first
  const atLast = shown === null || bounds === null || bounds.last === null || shown >= bounds.last
  const update = shown === null ? null : updateLinkWords(shown)
  // A month the address names outside the bounds steps straight back inside them.
  const previous = shown === null ? null : bounds?.last != null && shown > bounds.last ? bounds.last : addMonths(shown, -1)
  const next = shown === null ? null : bounds?.first != null && shown < bounds.first ? bounds.first : addMonths(shown, 1)

  return (
    <section className="card span-12 spending-transactions">
      <div className="txn-head">
        <h2 className="eyebrow">Transactions</h2>
        {shown !== null && bounds !== null && (
          <div className="txn-stepper" role="group" aria-label="Month">
            <BusyButton
              type="button"
              className="button"
              aria-label="Previous month"
              inert={atFirst}
              onClick={() => previous !== null && onMonth(previous)}
            >
              <ChevronLeft size={15} aria-hidden="true" />
            </BusyButton>
            <span className="txn-stepper-month" aria-live="polite">
              {monthHeading(shown)}
            </span>
            <BusyButton
              type="button"
              className="button"
              aria-label="Next month"
              inert={atLast}
              onClick={() => next !== null && onMonth(next)}
            >
              <ChevronRight size={15} aria-hidden="true" />
            </BusyButton>
          </div>
        )}
      </div>
      <FeedBanner
        error={probeError}
        retry={() => {
          setProbeError(null)
          setAttempt((count) => count + 1)
        }}
      />
      <FeedBanner
        error={householdError}
        retry={() => {
          setHouseholdError(null)
          setHouseholdAttempt((count) => count + 1)
        }}
        retryLabel="Retry the household"
      />
      {shown === null || people === null ? (
        probeError === null && householdError === null && <SkeletonCard height={320} label="Loading transactions…" />
      ) : (
        <>
          <TransactionsTable
            month={shown}
            categories={categories}
            people={people}
            state={state}
            onState={onState}
            categoryId={categoryId}
            onCategoryId={onCategoryId}
            takeHome={takeHome}
            onTakeHome={setTakeHome}
            onLoaded={(answer) => setBounds(boundsOf(answer))}
          />
          {update !== null && (
            <p className="drill-hint txn-update-line">
              {update.line} <Link to={update.href}>{update.link}</Link>
            </p>
          )}
        </>
      )}
    </section>
  )
}
