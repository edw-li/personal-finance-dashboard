import { createContext, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, getToken } from '../../api/client'
import { fetchCoverage } from '../../api/coverage'
import { getSnapshot, onSnapshotChange, setSnapshot } from '../../api/snapshotCache'
import { fetchWithholding } from '../../api/taxes'
import type { CoverageOut } from '../../types/api'
import { currentYear, todayIso } from '../../utils/months'
import { monthsToReview } from '../overview/attention'
import { COVERAGE_SNAPSHOT } from './snapshotKeys'

// The sidebar's task marks (2026-12-15 design idea 7): a count beside the two destinations that
// hold something the reader can act on, visible from every page. A mark is ALWAYS a task with a
// count; heads-ups that ask for nothing (the ESPP reset watch) stay on Overview, and a count of
// zero, or one the shell could not read, draws nothing, so a quiet sidebar means a clean month.

/** The tax comparison's flagged count, for the year it was read in (the withholding GET answers
 *  the current year only, so an answer from before a New Year rollover is not this year's). */
interface TaxFlag {
  year: number
  count: number
}

/** In the `taxes` family on purpose: every write that can move the comparison (a tax input, and
 *  the pay, comp, ESPP and limits records it is compared against) already drops that family. */
export const TAX_FLAG_SNAPSHOT = 'taxes:nav-flagged'

export interface NavTaskCounts {
  /** Past months awaiting review — Overview's review rows, uncapped. null = not known. */
  monthsToReview: number | null
  /** Current-year tax inputs that differ from the records. null = not known. */
  taxInputsDiffer: number | null
}

/** The shell's counts, as its sidebar marks show them, for the page under the outlet (Taxes'
 *  Inputs tab badge, 2026-12-16 secondary tabs §5): the same value, so the two hold through a
 *  re-read and clear together. Outside the shell nothing is known. */
export const NavTaskCountsContext = createContext<NavTaskCounts>({ monthsToReview: null, taxInputsDiffer: null })

export interface NavTask {
  count: number
  /** 'todo' (accent) — something to do; 'differs' (warn) — something that disagrees with the records. */
  tone: 'todo' | 'differs'
  /** The words the link's accessible name carries after its label. */
  phrase: string
}

/** The mark a destination carries, or null for none (every destination but two, and those two
 *  whenever their count is zero or unknown). */
export function navTaskFor(to: string, counts: NavTaskCounts): NavTask | null {
  if (to === '/update') {
    const count = counts.monthsToReview
    if (count === null || count <= 0) return null
    return { count, tone: 'todo', phrase: `${count} ${count === 1 ? 'month' : 'months'} to review` }
  }
  if (to === '/taxes') {
    const count = counts.taxInputsDiffer
    if (count === null || count <= 0) return null
    return {
      count,
      tone: 'differs',
      phrase: `${count} ${count === 1 ? 'input differs' : 'inputs differ'} from your records`,
    }
  }
  return null
}

/** The Monthly update count from a coverage answer: the same months Overview's card lists,
 *  counted before its cap of two. */
export function reviewCount(coverage: CoverageOut | null): number | null {
  if (coverage === null) return null
  return monthsToReview(coverage.review_months, todayIso(), coverage.time?.flows_due).length
}

/**
 * The two counts, read AFTER first paint (a passive effect) so the navigation never waits on
 * them: `GET /coverage` — the scope row's own cheap presence read, shared under its snapshot key
 * — then the current year's withholding, whose reconciliation the server memoises per data
 * version and day. The tax read waits for the first one so the year it asks for is the server's
 * (every response names the product day), not the browser's.
 *
 * Both answers live in the snapshot cache, and this hook listens to it: a write anywhere (the
 * scope row's own coverage read on a month page) updates the mark for free, and the family drop
 * that follows a month review or a tax-input save re-reads it, so the mark clears without a
 * reload. A failed read is silence: no mark, never an error surface in the navigation.
 *
 * `page` is where the reader is (the pathname). A read that failed left its count unknown, and on
 * a slow or restarting server that is every read of the first page; the next page they open asks
 * again for what is still unknown, and only for that, so a mark that is owed is not lost for the
 * whole session.
 */
export function useNavTasks(page?: string): NavTaskCounts {
  const [coverage, setCoverage] = useState<CoverageOut | null>(
    () => getSnapshot<CoverageOut>(COVERAGE_SNAPSHOT) ?? null,
  )
  const [tax, setTax] = useState<TaxFlag | null>(() => getSnapshot<TaxFlag>(TAX_FLAG_SNAPSHOT) ?? null)
  // The two reads the effect below builds, for the retry after it.
  const reads = useRef<{ coverage: () => Promise<void>; tax: () => Promise<void> } | null>(null)

  useEffect(() => {
    let live = true
    // Writes go through the cache, and the listener below turns them into state: one path for
    // this hook's answers and for the scope row's.
    const readCoverage = () =>
      fetchCoverage()
        .then((data) => setSnapshot(COVERAGE_SNAPSHOT, data))
        .catch(() => {
          if (live) setCoverage(null)
        })
    const readTax = () => {
      const year = currentYear()
      return fetchWithholding(year)
        .then((withholding) =>
          setSnapshot(TAX_FLAG_SNAPSHOT, { year, count: withholding.reconciliation?.flagged_count ?? 0 }),
        )
        .catch((error: unknown) => {
          // No row for this year yet: nothing can differ from the records. That is an answer, a
          // clean one, so it is kept like any other and not asked for again on the next page.
          if (error instanceof ApiError && error.status === 404) setSnapshot(TAX_FLAG_SNAPSHOT, { year, count: 0 })
          else if (live) setTax(null)
        })
    }
    reads.current = { coverage: readCoverage, tax: readTax }
    const stop = onSnapshotChange((key, value) => {
      if (!live || (key !== COVERAGE_SNAPSHOT && key !== TAX_FLAG_SNAPSHOT)) return
      if (value !== undefined) {
        if (key === COVERAGE_SNAPSHOT) setCoverage(value as CoverageOut)
        else setTax(value as TaxFlag)
        return
      }
      // Dropped. The old count stays up until the re-read answers, so a mark that is still owed
      // does not blink; with no session (logout wipes the cache) there is nothing to re-read,
      // and an unauthenticated GET would end the session the reader is already leaving.
      if (getToken() === null) {
        if (key === COVERAGE_SNAPSHOT) setCoverage(null)
        else setTax(null)
        return
      }
      void (key === COVERAGE_SNAPSHOT ? readCoverage() : readTax())
    })
    void readCoverage().then(() => (live ? readTax() : undefined))
    return () => {
      live = false
      stop()
      reads.current = null
    }
  }, [])

  // The retry. Skips the arrival (the effect above has just asked) and anything already known.
  const arrived = useRef(false)
  useEffect(() => {
    if (!arrived.current) {
      arrived.current = true
      return
    }
    const again = reads.current
    if (again === null || getToken() === null) return
    const taxKnown = () => getSnapshot<TaxFlag>(TAX_FLAG_SNAPSHOT)?.year === currentYear()
    if (getSnapshot(COVERAGE_SNAPSHOT) === undefined) {
      // The tax read waits for this one for the same reason it did on arrival: the server's day.
      void again.coverage().then(() => (taxKnown() ? undefined : reads.current?.tax()))
    } else if (!taxKnown()) {
      void again.tax()
    }
  }, [page])

  const monthsToReview = reviewCount(coverage)
  const taxInputsDiffer = tax !== null && tax.year === currentYear() ? tax.count : null
  // One object per pair of counts, so a reader of NavTaskCountsContext re-renders only when one moves.
  return useMemo(() => ({ monthsToReview, taxInputsDiffer }), [monthsToReview, taxInputsDiffer])
}
