import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import { clearSnapshots } from '../api/snapshotCache'
import { armGrowIn, collapseOut } from '../components/feedback/rowMotion'
import ToastProvider from '../components/ToastProvider'
import { bars, esppLotsResponse, septOffering } from '../testing/esppFixtures'
import { ACME_MODELER_2031, ACME_ROW_AUG_2031, ACME_ROW_FEB_2031 } from '../testing/esppPolicyFixtures'
import EsppPage from './EsppPage'

// The modeler's Reset rolls its stored row up and grows the derived row the reload puts in its slot
// (2026-12-09 dialog polish spec §9.1, D46). Both watched; jsdom has no element.animate, so neither
// would move anything here.
vi.mock('../components/feedback/rowMotion', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../components/feedback/rowMotion')>()
  return { ...actual, armGrowIn: vi.fn(actual.armGrowIn), collapseOut: vi.fn(actual.collapseOut) }
})
vi.mock('../api/espp', () => ({
  fetchLots: vi.fn(), createLot: vi.fn(), updateLot: vi.fn(), deleteLot: vi.fn(),
  fetchOfferings: vi.fn(), createOffering: vi.fn(), updateOffering: vi.fn(), deleteOffering: vi.fn(),
  createPeriod: vi.fn(), updatePeriod: vi.fn(), deletePeriod: vi.fn(), fetchModeler: vi.fn(),
  fetchPeriods: vi.fn(), updateLotLogged: vi.fn(), updateOfferingLogged: vi.fn(), updatePeriodLogged: vi.fn(),
}))
vi.mock('../api/prices', () => ({ fetchPriceHistory: vi.fn() }))
// echarts is never rendered in jsdom (house law).
vi.mock('../components/EChart', async () => {
  const { createElement } = await import('react')
  return { default: ({ ariaLabel }: { ariaLabel?: string }) => createElement('div', { 'aria-label': ariaLabel }) }
})
import { deletePeriod, fetchLots, fetchModeler, fetchOfferings, fetchPeriods } from '../api/espp'
import { fetchPriceHistory } from '../api/prices'

const AUGUST = ACME_ROW_AUG_2031.label
/** The same year once August's stored period is gone: the planner derives the slot again. */
const DERIVED_YEAR = {
  ...ACME_MODELER_2031,
  periods: [ACME_ROW_FEB_2031, { ...ACME_ROW_AUG_2031, id: null, stored: false }],
}

const periodRow = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('tr[data-period-label]')].find((row) => row.dataset.periodLabel === label) ?? null

let restore = vi.fn()
/** Whether the row already carried data-leaving when it was measured for its collapse. */
let leavingAtCollapse: boolean | null = null
/** What the armed finder answered at the moment it was armed. */
let atArm: Element | null | undefined

beforeEach(() => {
  clearSnapshots()
  vi.mocked(fetchLots).mockResolvedValue(esppLotsResponse())
  vi.mocked(fetchOfferings).mockResolvedValue([septOffering])
  vi.mocked(fetchModeler).mockResolvedValue(ACME_MODELER_2031)
  vi.mocked(fetchPeriods).mockResolvedValue([])
  vi.mocked(fetchPriceHistory).mockResolvedValue({ ticker: 'ACME', points: bars })
  restore = vi.fn()
  leavingAtCollapse = null
  atArm = undefined
  vi.mocked(collapseOut).mockImplementation((row) => {
    leavingAtCollapse = row.hasAttribute('data-leaving')
    return { restore, done: Promise.resolve('none') }
  })
  vi.mocked(armGrowIn).mockImplementation((find) => {
    atArm = typeof find === 'string' ? document.querySelector(find) : find()
    return () => {}
  })
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

const renderPurchase = () =>
  render(<ToastProvider><MemoryRouter initialEntries={['/espp?section=purchase']}><EsppPage /></MemoryRouter></ToastProvider>)

describe('EsppPage — a Reset rolls its row up and grows the derived row in (dialog polish spec §9.1)', () => {
  it('collapses the stored row as the request goes out, arms the derived row before the reload, and settles after it', async () => {
    let answer: (value: { batchId: string | null }) => void = () => {}
    vi.mocked(deletePeriod).mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    renderPurchase()
    const reset = await screen.findByRole('button', { name: `Reset ${AUGUST} to derived values` })
    const stored = periodRow(AUGUST)
    fireEvent.click(reset)
    // Measured as it stands, before data-leaving goes on.
    expect(vi.mocked(collapseOut)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(collapseOut).mock.calls[0][0]).toBe(stored)
    expect(leavingAtCollapse).toBe(false)
    expect(stored?.hasAttribute('data-leaving')).toBe(true)
    expect(vi.mocked(armGrowIn)).not.toHaveBeenCalled()

    vi.mocked(fetchModeler).mockResolvedValue(DERIVED_YEAR)
    await act(async () => answer({ batchId: 'period-batch' }))
    await screen.findByText(`Reset the ${AUGUST} purchase period`)
    // Armed while the stored row still stood: that row is never the one it grows.
    expect(vi.mocked(armGrowIn)).toHaveBeenCalledTimes(1)
    expect(atArm).toBe(stored)
    const [find] = vi.mocked(armGrowIn).mock.calls[0]
    if (typeof find === 'string') throw new Error('expected a finder function')
    const derived = periodRow(AUGUST)
    expect(derived).not.toBe(stored)
    expect(find()).toBe(derived)
    // The collapse settles once the reload has drawn the derived row.
    expect(restore).toHaveBeenCalledTimes(1)
  })

  it('unrolls a refused reset and grows nothing', async () => {
    vi.mocked(deletePeriod).mockRejectedValueOnce(new ApiError('This purchase period changed; reload it first.', 409))
    renderPurchase()
    const reset = await screen.findByRole('button', { name: `Reset ${AUGUST} to derived values` })
    fireEvent.click(reset)
    await screen.findByText('This purchase period changed; reload it first.')
    expect(restore).toHaveBeenCalledTimes(1)
    expect(periodRow(AUGUST)?.hasAttribute('data-leaving')).toBe(false)
    expect(vi.mocked(armGrowIn)).not.toHaveBeenCalled()
  })
})
