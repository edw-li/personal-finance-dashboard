import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACME_MODELER_2032, ACME_RATE_PERIOD } from '../testing/esppPolicyFixtures'
import { fetchModeler, fetchPeriods, updatePeriod, updatePeriodLogged } from './espp'

// The ESPP clients through the REAL transport (loggedClients.test.ts's posture): only fetch is
// stubbed, so each case pins the request its client builds.
const fetchMock = vi.fn()

/** Every call answers 200 with `body`, naming `batch` in X-Change-Batch when one is given. A
 *  fresh Response per call: a body can be read only once. */
function answer(body: unknown, batch?: string): void {
  fetchMock.mockImplementation(
    async () =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: batch === undefined ? {} : { 'X-Change-Batch': batch },
      }),
  )
}

const sent = () =>
  fetchMock.mock.calls.map(([url, init]) => ({
    url: String(url),
    method: (init as RequestInit | undefined)?.method,
    body: (init as RequestInit | undefined)?.body,
  }))

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  fetchMock.mockReset()
})

describe('ESPP clients (2026-12-06 spec §14)', () => {
  it('lists the stored periods with a plain GET — the rate checks read it', async () => {
    answer([ACME_RATE_PERIOD])
    await expect(fetchPeriods()).resolves.toEqual([ACME_RATE_PERIOD])
    expect(sent()).toEqual([{ url: '/api/v1/espp/periods', method: undefined, body: undefined }])
  })

  it('asks the modeler for an assumed reset only when ticked', async () => {
    answer(ACME_MODELER_2032)
    await fetchModeler({ year: 2031, assumeReset: true })
    await fetchModeler({ assumeReset: false })
    await fetchModeler()
    expect(sent().map((call) => call.url)).toEqual([
      '/api/v1/espp/modeler?year=2031&assume_reset=true',
      '/api/v1/espp/modeler',
      '/api/v1/espp/modeler',
    ])
  })

  it('updatePeriodLogged sends what updatePeriod sends and names the batch', async () => {
    answer(ACME_RATE_PERIOD, 'b-7')
    await expect(updatePeriodLogged(53, { contribution_pct: '0.070000000' })).resolves.toEqual({
      data: ACME_RATE_PERIOD,
      batchId: 'b-7',
    })
    await updatePeriod(53, { contribution_pct: '0.070000000' })
    const [logged, plain] = sent()
    expect(logged).toEqual({
      url: '/api/v1/espp/periods/53',
      method: 'PATCH',
      body: JSON.stringify({ contribution_pct: '0.070000000' }),
    })
    expect(plain).toEqual(logged)
  })
})
