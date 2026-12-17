import { act, cleanup, render, screen } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, invalidateForMutation } from '../../api/client'
import { fetchConnectionsAttention } from '../../api/connections'
import { fetchCoverage } from '../../api/coverage'
import type { ReviewState } from '../../api/monthReview'
import { clearSnapshots, getSnapshot, setSnapshot } from '../../api/snapshotCache'
import { fetchWithholding } from '../../api/taxes'
import { flowsPart, timeStatus } from '../../testing/timeFixtures'
import type { CoverageOut, WithholdingOut } from '../../types/api'
import { setServerToday } from '../../utils/productToday'
import {
  clearPendingSignIn,
  holdPendingSignIn,
  resetPendingSignInForTests,
} from '../settings/connections/pendingSignIn'
import { CONNECTIONS_ATTENTION_SNAPSHOT, navTaskFor, reviewCount, TAX_FLAG_SNAPSHOT, useNavTasks } from './navTasks'
import { COVERAGE_SNAPSHOT } from './snapshotKeys'

vi.mock('../../api/connections', () => ({ fetchConnectionsAttention: vi.fn() }))
vi.mock('../../api/coverage', () => ({ fetchCoverage: vi.fn() }))
vi.mock('../../api/taxes', () => ({ fetchWithholding: vi.fn() }))

// Made-up months and counts throughout. The product day is pinned so "past month" is stable.
const TODAY = '2026-10-15'
const YEAR = 2026

const review = (month: string, state: ReviewState) => ({ month, state }) as NonNullable<CoverageOut['review_months']>[number]

function coverage(reviews: [string, ReviewState][], flowsDue: string[] = []): CoverageOut {
  return {
    review_months: reviews.map(([month, state]) => review(month, state)),
    time: timeStatus(TODAY, { flows_due: flowsDue.map((month) => flowsPart(month)) }),
  } as unknown as CoverageOut
}

const withholding = (flagged: number) => ({ reconciliation: { flagged_count: flagged } }) as unknown as WithholdingOut

const FIVE_TO_REVIEW = coverage([
  ['2026-03-01', 'ready_to_review'],
  ['2026-04-01', 'needs_review'],
  ['2026-05-01', 'in_progress'],
  ['2026-06-01', 'ready_to_review'],
  ['2026-07-01', 'ready_to_review'],
  ['2026-08-01', 'closed'],
  ['2026-10-01', 'in_progress'], // the month in progress is never a task
])

function Probe({ page }: { page?: string }) {
  const counts = useNavTasks(page)
  return (
    <p>
      months={String(counts.monthsToReview)} tax={String(counts.taxInputsDiffer)}
      {/* Its own element, so the two older counts keep the one text the tests below read. */}
      <span> connections={String(counts.connectionsNeedYou)}</span>
    </p>
  )
}

const flush = () => act(async () => {})

beforeEach(() => {
  clearSnapshots()
  setServerToday(TODAY)
  localStorage.setItem('finance_token', 'test-token')
  vi.mocked(fetchCoverage).mockReset().mockResolvedValue(FIVE_TO_REVIEW)
  vi.mocked(fetchWithholding).mockReset().mockResolvedValue(withholding(3))
  vi.mocked(fetchConnectionsAttention).mockReset().mockResolvedValue({ count: 0 })
  resetPendingSignInForTests()
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  resetPendingSignInForTests()
})

describe('navTaskFor — the mark and its words', () => {
  it('marks only Monthly update, Taxes and Connections, singular and plural', () => {
    const counts = { monthsToReview: 3, taxInputsDiffer: 5, connectionsNeedYou: 2 }
    const one = { monthsToReview: 1, taxInputsDiffer: 1, connectionsNeedYou: 1 }
    expect(navTaskFor('/update', counts)).toEqual({ count: 3, tone: 'todo', phrase: '3 months to review' })
    expect(navTaskFor('/taxes', counts)).toEqual({ count: 5, tone: 'differs', phrase: '5 inputs differ from your records' })
    expect(navTaskFor('/connections', counts)).toEqual({ count: 2, tone: 'differs', phrase: '2 need attention' })
    expect(navTaskFor('/update', one)?.phrase).toBe('1 month to review')
    expect(navTaskFor('/taxes', one)?.phrase).toBe('1 input differs from your records')
    expect(navTaskFor('/connections', one)?.phrase).toBe('1 needs attention')
    for (const to of ['/', '/espp', '/spending', '/settings', '/guide']) expect(navTaskFor(to, counts)).toBeNull()
  })

  it('draws nothing for zero or an unknown count', () => {
    for (const counts of [
      { monthsToReview: 0, taxInputsDiffer: 0, connectionsNeedYou: 0 },
      { monthsToReview: null, taxInputsDiffer: null, connectionsNeedYou: null },
    ]) {
      expect(navTaskFor('/update', counts)).toBeNull()
      expect(navTaskFor('/taxes', counts)).toBeNull()
      expect(navTaskFor('/connections', counts)).toBeNull()
    }
  })
})

describe('reviewCount', () => {
  it('counts every month awaiting review, not the two the Overview card has room for', () => {
    expect(reviewCount(FIVE_TO_REVIEW)).toBe(5)
  })

  it('leaves a month the flows line asks for to that line, as Overview does', () => {
    expect(reviewCount(coverage([['2026-09-01', 'ready_to_review'], ['2026-08-01', 'ready_to_review']], ['2026-09-01']))).toBe(1)
  })

  it('is unknown without an answer and zero on a clean book', () => {
    expect(reviewCount(null)).toBeNull()
    expect(reviewCount(coverage([['2026-08-01', 'closed']]))).toBe(0)
    expect(reviewCount({ time: null } as unknown as CoverageOut)).toBe(0)
  })
})

describe('useNavTasks', () => {
  it('reads both counts after first paint, never during render or layout', async () => {
    const atLayout: number[] = []
    function Paint() {
      useLayoutEffect(() => {
        atLayout.push(vi.mocked(fetchCoverage).mock.calls.length + vi.mocked(fetchWithholding).mock.calls.length)
      }, [])
      return null
    }
    render(
      <>
        <Probe />
        <Paint />
      </>,
    )
    expect(atLayout).toEqual([0])
    await flush()
    expect(screen.getByText('months=5 tax=3')).toBeTruthy()
    expect(fetchCoverage).toHaveBeenCalledTimes(1)
    expect(fetchWithholding).toHaveBeenCalledWith(YEAR)
  })

  it('asks for the tax year only once the coverage read has named the server day', async () => {
    let answer: (value: CoverageOut) => void = () => {}
    vi.mocked(fetchCoverage).mockReturnValue(new Promise((resolve) => (answer = resolve)))
    render(<Probe />)
    await flush()
    expect(fetchWithholding).not.toHaveBeenCalled()
    await act(async () => answer(FIVE_TO_REVIEW))
    expect(fetchWithholding).toHaveBeenCalledTimes(1)
  })

  it('shows nothing for a failed read, silently', async () => {
    vi.mocked(fetchCoverage).mockRejectedValue(new Error('offline'))
    vi.mocked(fetchWithholding).mockRejectedValue(new Error('404'))
    render(<Probe />)
    await flush()
    expect(screen.getByText('months=null tax=null')).toBeTruthy()
  })

  it('asks again on the next page for a count a failed read left unknown, and only for that', async () => {
    // The first page lands on a slow server: both reads fail.
    vi.mocked(fetchCoverage).mockRejectedValueOnce(new Error('timed out'))
    vi.mocked(fetchWithholding).mockRejectedValueOnce(new Error('timed out'))
    const { rerender } = render(<Probe page="/" />)
    await flush()
    expect(screen.getByText('months=null tax=null')).toBeTruthy()
    // The reader opens another page; the server answers now.
    rerender(<Probe page="/spending" />)
    await flush()
    expect(screen.getByText('months=5 tax=3')).toBeTruthy()
    expect(fetchCoverage).toHaveBeenCalledTimes(2)
    expect(fetchWithholding).toHaveBeenCalledTimes(2)
    // Both known: later pages ask for nothing.
    rerender(<Probe page="/taxes" />)
    rerender(<Probe page="/" />)
    await flush()
    expect(fetchCoverage).toHaveBeenCalledTimes(2)
    expect(fetchWithholding).toHaveBeenCalledTimes(2)
  })

  it('takes "no tax row for this year" as a clean answer, not a failure to retry', async () => {
    vi.mocked(fetchWithholding).mockRejectedValue(new ApiError('Not found', 404))
    const { rerender } = render(<Probe page="/" />)
    await flush()
    expect(screen.getByText('months=5 tax=0')).toBeTruthy()
    expect(getSnapshot(TAX_FLAG_SNAPSHOT)).toEqual({ year: YEAR, count: 0 })
    rerender(<Probe page="/spending" />)
    await flush()
    expect(fetchWithholding).toHaveBeenCalledTimes(1)
  })

  it('paints a cached answer at once and takes any later write to the shared key', async () => {
    setSnapshot(COVERAGE_SNAPSHOT, coverage([['2026-07-01', 'ready_to_review']]))
    setSnapshot(TAX_FLAG_SNAPSHOT, { year: YEAR, count: 2 })
    vi.mocked(fetchCoverage).mockReturnValue(new Promise(() => {}))
    render(<Probe />)
    expect(screen.getByText('months=1 tax=2')).toBeTruthy()
    // The scope row's own coverage read on a month page lands under the same key.
    act(() => setSnapshot(COVERAGE_SNAPSHOT, FIVE_TO_REVIEW))
    expect(screen.getByText('months=5 tax=2')).toBeTruthy()
  })

  it("ignores a tax answer from another year (a New Year's rollover)", async () => {
    setSnapshot(TAX_FLAG_SNAPSHOT, { year: YEAR - 1, count: 4 })
    vi.mocked(fetchCoverage).mockReturnValue(new Promise(() => {}))
    render(<Probe />)
    expect(screen.getByText('months=null tax=null')).toBeTruthy()
  })

  it('clears the Monthly update mark when a month review save drops the shell family', async () => {
    render(<Probe />)
    await flush()
    expect(screen.getByText('months=5 tax=3')).toBeTruthy()
    vi.mocked(fetchCoverage).mockResolvedValue(coverage([['2026-07-01', 'closed']]))
    await act(async () => invalidateForMutation('/month-review/months/2026-07-01'))
    expect(fetchCoverage).toHaveBeenCalledTimes(2)
    expect(fetchWithholding).toHaveBeenCalledTimes(1) // a month save does not move the tax comparison
    expect(screen.getByText('months=0 tax=3')).toBeTruthy()
  })

  it('clears the Taxes mark when a tax-input save drops the taxes family', async () => {
    render(<Probe />)
    await flush()
    vi.mocked(fetchWithholding).mockResolvedValue(withholding(0))
    await act(async () => invalidateForMutation(`/taxes/years/${YEAR}/inputs`))
    expect(fetchWithholding).toHaveBeenCalledTimes(2)
    expect(fetchCoverage).toHaveBeenCalledTimes(1)
    expect(screen.getByText('months=5 tax=0')).toBeTruthy()
  })

  it('keeps the old count up while the re-read is out, then drops it if the re-read fails', async () => {
    render(<Probe />)
    await flush()
    let fail: (reason: Error) => void = () => {}
    vi.mocked(fetchCoverage).mockReturnValue(new Promise((_, reject) => (fail = reject)))
    await act(async () => invalidateForMutation('/spending/months/2026-07-01'))
    expect(screen.getByText('months=5 tax=3')).toBeTruthy()
    await act(async () => fail(new Error('offline')))
    expect(screen.getByText('months=null tax=3')).toBeTruthy()
  })

  // 2026-12-16 secondary tabs §5: the counts travel to the page through a context, so a reader
  // re-renders only when a count moves.
  it('returns the same object until a count changes', async () => {
    const seen: object[] = []
    function Keep({ page }: { page?: string }) {
      seen.push(useNavTasks(page))
      return null
    }
    const view = render(<Keep page="/a" />)
    await flush()
    const settled = seen[seen.length - 1]
    view.rerender(<Keep page="/a" />)
    expect(seen[seen.length - 1]).toBe(settled)
    vi.mocked(fetchWithholding).mockResolvedValue(withholding(1))
    await act(async () => invalidateForMutation(`/taxes/years/${YEAR}/inputs`))
    expect(seen[seen.length - 1]).not.toBe(settled)
    expect(seen[seen.length - 1]).toEqual({ monthsToReview: 5, taxInputsDiffer: 1, connectionsNeedYou: 0 })
  })

  it('does not re-read after logout wipes the cache: no token, no request, no marks', async () => {
    vi.mocked(fetchConnectionsAttention).mockResolvedValue({ count: 2 })
    render(<Probe />)
    await flush()
    expect(screen.getByText('connections=2')).toBeTruthy()
    localStorage.removeItem('finance_token')
    act(() => clearSnapshots())
    expect(fetchCoverage).toHaveBeenCalledTimes(1)
    expect(fetchWithholding).toHaveBeenCalledTimes(1)
    expect(fetchConnectionsAttention).toHaveBeenCalledTimes(1)
    expect(screen.getByText('months=null tax=null')).toBeTruthy()
    expect(screen.getByText('connections=null')).toBeTruthy()
    expect(getSnapshot(COVERAGE_SNAPSHOT)).toBeUndefined()
  })
})

// Connections (2026-12-17): the server's count of what needs the reader there, plus a sign-in this
// tab holds unsaved.
describe('useNavTasks — the Connections count', () => {
  const HELD = {
    body: { public_token: 'public-test', institution_id: 'ins_1', institution_name: 'Example Bank', person_id: null },
    institution: 'Example Bank',
    state: 'failed' as const,
    confirmDuplicate: false,
    reason: null,
    at: 0,
    knownIds: [],
  }

  it('reads the count after first paint, without waiting for the other two', async () => {
    vi.mocked(fetchCoverage).mockReturnValue(new Promise(() => {}))
    vi.mocked(fetchConnectionsAttention).mockResolvedValue({ count: 2 })
    render(<Probe />)
    expect(screen.getByText('connections=null')).toBeTruthy()
    await flush()
    expect(screen.getByText('connections=2')).toBeTruthy()
    expect(getSnapshot(CONNECTIONS_ATTENTION_SNAPSHOT)).toEqual({ count: 2 })
  })

  it('takes the count the Connections page writes from its overview', async () => {
    render(<Probe />)
    await flush()
    expect(screen.getByText('connections=0')).toBeTruthy()
    act(() => setSnapshot(CONNECTIONS_ATTENTION_SNAPSHOT, { count: 3 }))
    expect(screen.getByText('connections=3')).toBeTruthy()
    expect(fetchConnectionsAttention).toHaveBeenCalledTimes(1)
  })

  it('reads it again after a change to a login, which wipes the whole cache', async () => {
    vi.mocked(fetchConnectionsAttention).mockResolvedValue({ count: 1 })
    render(<Probe />)
    await flush()
    expect(screen.getByText('connections=1')).toBeTruthy()
    vi.mocked(fetchConnectionsAttention).mockResolvedValue({ count: 0 })
    await act(async () => invalidateForMutation('/connections/4/refresh'))
    expect(fetchConnectionsAttention).toHaveBeenCalledTimes(2)
    expect(screen.getByText('connections=0')).toBeTruthy()
  })

  // The two connections prefixes the cache maps by name (spending-from-transactions spec §9.8): a
  // placement on the Spending page or a write on the Spending card can move what needs the reader.
  it.each(['/connections/transactions/9001', '/connections/spending/accounts/7'])(
    'reads it again after a write to %s, which drops the connections family by name',
    async (path) => {
      vi.mocked(fetchConnectionsAttention).mockResolvedValue({ count: 1 })
      render(<Probe />)
      await flush()
      expect(screen.getByText('connections=1')).toBeTruthy()
      vi.mocked(fetchConnectionsAttention).mockResolvedValue({ count: 0 })
      await act(async () => invalidateForMutation(path))
      expect(fetchConnectionsAttention).toHaveBeenCalledTimes(2)
      expect(screen.getByText('connections=0')).toBeTruthy()
    },
  )

  it('is left alone by a save that cannot have moved it', async () => {
    render(<Probe />)
    await flush()
    await act(async () => invalidateForMutation('/month-review/months/2026-07-01'))
    await act(async () => invalidateForMutation(`/taxes/years/${YEAR}/inputs`))
    expect(fetchConnectionsAttention).toHaveBeenCalledTimes(1)
  })

  it('shows nothing for a failed read and asks again on the next page', async () => {
    vi.mocked(fetchConnectionsAttention).mockRejectedValueOnce(new Error('timed out'))
    const { rerender } = render(<Probe page="/" />)
    await flush()
    expect(screen.getByText('connections=null')).toBeTruthy()
    vi.mocked(fetchConnectionsAttention).mockResolvedValue({ count: 1 })
    rerender(<Probe page="/spending" />)
    await flush()
    expect(screen.getByText('connections=1')).toBeTruthy()
    // Known now: later pages ask for nothing.
    rerender(<Probe page="/taxes" />)
    await flush()
    expect(fetchConnectionsAttention).toHaveBeenCalledTimes(2)
  })

  it('counts a sign-in held unsaved as one more, even while the server’s count is unknown', async () => {
    vi.mocked(fetchConnectionsAttention).mockRejectedValue(new Error('offline'))
    render(<Probe />)
    await flush()
    expect(screen.getByText('connections=null')).toBeTruthy()
    act(() => holdPendingSignIn(HELD))
    expect(screen.getByText('connections=1')).toBeTruthy()
    act(() => clearPendingSignIn())
    expect(screen.getByText('connections=null')).toBeTruthy()
  })

  it('adds a held sign-in to the server’s count and drops it when it is saved or discarded', async () => {
    vi.mocked(fetchConnectionsAttention).mockResolvedValue({ count: 2 })
    render(<Probe />)
    await flush()
    act(() => holdPendingSignIn(HELD))
    expect(screen.getByText('connections=3')).toBeTruthy()
    act(() => clearPendingSignIn())
    expect(screen.getByText('connections=2')).toBeTruthy()
  })
})
