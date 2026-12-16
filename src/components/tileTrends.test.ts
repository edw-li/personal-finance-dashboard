import { describe, expect, it } from 'vitest'
import type { PortfolioHistory, TaxSummaryOut } from '../types/api'
import { balanceTrend, flowTrend, portfolioTrend, spendTrend, taxSplit } from './tileTrends'

/** Twenty months of first-of-month dates from Jan 2025. */
const MONTHS = Array.from({ length: 20 }, (_, i) => `${2025 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-01`)
const VALUES = MONTHS.map((_, i) => String(100 + i))

const values = (trend: ReturnType<typeof balanceTrend>) =>
  trend === undefined || trend.kind === 'split' ? undefined : trend.values

describe('balanceTrend', () => {
  it('runs from the balance a year before the figure to the figure itself', () => {
    // Index 17 is Jun 2026; a year before is Jun 2025, index 5.
    const trend = balanceTrend(MONTHS, VALUES, 17)
    expect(trend?.kind).toBe('line')
    expect(values(trend)).toEqual(Array.from({ length: 13 }, (_, i) => 105 + i))
  })

  it('stops at the figure, never drawing a later snapshot, and keeps a missing balance a gap', () => {
    const withGap = VALUES.map((v, i) => (i === 3 ? null : v))
    expect(values(balanceTrend(MONTHS, withGap, 4))).toEqual([100, 101, 102, NaN, 104])
  })

  it('keeps a liability signed', () => {
    expect(values(balanceTrend(MONTHS.slice(0, 3), ['-100.00', '-250.50', '-90.00'], 2))).toEqual([-100, -250.5, -90])
  })

  it('has no trend for a month it does not hold', () => {
    expect(balanceTrend(MONTHS, VALUES, -1)).toBeUndefined()
  })
})

describe('flowTrend', () => {
  it('draws the twelve months ending at the figure, an unentered month as a gap', () => {
    const trend = flowTrend(MONTHS, VALUES, 17, new Set([MONTHS[10]]))
    expect(trend?.kind).toBe('bars')
    // Jul 2025 (index 6) through Jun 2026 (index 17).
    expect(values(trend)).toEqual([106, 107, 108, 109, NaN, 111, 112, 113, 114, 115, 116, 117])
  })
})

describe('spendTrend', () => {
  it('reads living spending through the figure’s month when the server names it', () => {
    const matrix = {
      months: MONTHS.slice(0, 5),
      totals: ['9', '9', '9', '9', '9'],
      living_total: ['1', '2', '3', '4', '5'],
      default_month: MONTHS[3],
    }
    // The month after the figure's (in progress) is left out.
    expect(values(spendTrend(matrix, MONTHS[3]))).toEqual([1, 2, 3, 4])
  })

  it('reads the totals an older payload computes the figure from', () => {
    expect(values(spendTrend({ months: MONTHS.slice(0, 3), totals: ['7', '8', '9'] }, MONTHS[2]))).toEqual([7, 8, 9])
  })

  it('has none without a month', () => {
    expect(spendTrend({ months: MONTHS.slice(0, 3), totals: ['7', '8', '9'] }, null)).toBeUndefined()
  })
})

describe('portfolioTrend', () => {
  const history: PortfolioHistory = {
    dates: ['2025-01-06', '2025-06-02', '2026-01-05', '2026-03-02', '2026-06-01'],
    market_value: ['10', '20', '30', '40', '50'],
    cost_basis: [], sp500: [], benchmark: [],
  }

  it('runs a year of checkpoints to the live value the tile states', () => {
    expect(values(portfolioTrend(history, '55.00'))).toEqual([20, 30, 40, 50, 55])
  })

  it('ends at the last checkpoint when there is no live value', () => {
    expect(values(portfolioTrend(history, null))).toEqual([20, 30, 40, 50])
  })

  it('has none for an empty history', () => {
    expect(portfolioTrend({ ...history, dates: [], market_value: [] }, '5')).toBeUndefined()
  })
})

describe('taxSplit', () => {
  it('splits the estimate into federal, state and payroll that add up to the engine’s seven lines', () => {
    const line = (tax: string) => ({ tax })
    const summary = {
      year: 2026,
      federal: line('100.00'), state: line('40.00'), capital_gains: line('10.00'), niit: line('5.00'),
      medicare: line('7.00'), social_security: line('20.00'), disability: line('3.00'),
    } as unknown as TaxSummaryOut
    expect(taxSplit(summary)).toEqual({
      kind: 'split',
      parts: [{ label: 'Federal', value: 115 }, { label: 'State', value: 40 }, { label: 'Payroll', value: 30 }],
    })
    // NIIT is optional on the wire; absent is no tax.
    const older = { ...summary, niit: undefined } as unknown as TaxSummaryOut
    const parts = taxSplit(older)
    expect(parts.kind === 'split' ? parts.parts[0].value : null).toBe(110)
  })
})
