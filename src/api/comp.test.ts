import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { previewReview } from './comp'
import { clearSnapshots, getSnapshot, setSnapshot } from './snapshotCache'
import type { ReviewIn } from '../types/api'

// The statement form's live preview through the REAL transport (loggedClients.test.ts's posture:
// only fetch is stubbed). It fires on every pause in typing, so the two things that matter are
// what it must NOT do — drop the snapshot cache the way a write does — and that an answer arriving
// for a superseded request never reaches the form. Invented figures (the repository is public).

const fetchMock = vi.fn()

const BODY: ReviewIn = {
  label: 'FY31 Focal',
  current_base: '100000',
  base_effective_date: '2030-03-01',
  grants: [],
}

const PREVIEW = { review: {}, grants: [], unvested_check: null, problems: [] }

function respond(): Response {
  return new Response(JSON.stringify(PREVIEW), { status: 200 })
}

beforeEach(() => {
  clearSnapshots()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  fetchMock.mockReset()
})

describe('previewReview', () => {
  it('POSTs the statement and leaves every snapshot standing — it writes nothing', async () => {
    fetchMock.mockImplementation(async () => respond())
    setSnapshot('comp:events', ['cached'])
    setSnapshot('paycheck:profiles', ['cached'])

    expect(await previewReview(BODY)).toEqual(PREVIEW)

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/v1/comp/reviews/preview')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual(BODY)
    // A write to /comp would have dropped both families (client.ts MUTATION_FAMILIES).
    expect(getSnapshot('comp:events')).toEqual(['cached'])
    expect(getSnapshot('paycheck:profiles')).toEqual(['cached'])
  })

  it('throws an answer away when its request was aborted while it was in flight', async () => {
    const controller = new AbortController()
    fetchMock.mockImplementation(async () => {
      // A newer keystroke supersedes this request before its answer lands.
      controller.abort()
      return respond()
    })

    await expect(previewReview(BODY, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('sends nothing for a request already aborted', async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(previewReview(BODY, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
