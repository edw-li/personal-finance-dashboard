import { describe, expect, it } from 'vitest'
import type { TaxYearOut } from '../../types/api'
import { defaultTaxYear } from './taxYears'

const row = (year: number, input_count: number, bracket_count = 42): TaxYearOut => ({
  year, notes: null, input_count, bracket_count, filing_status: 'single',
})

describe('defaultTaxYear', () => {
  it('is the newest year that has inputs, not the newest year', () => {
    // Next year's tables typed in ahead of time: 2027 exists, but nothing has been entered for it.
    expect(defaultTaxYear([row(2025, 21), row(2026, 21), row(2027, 0)])?.year).toBe(2026)
  })

  it('is the newest year once that year has its first input', () => {
    expect(defaultTaxYear([row(2025, 21), row(2026, 21), row(2027, 1)])?.year).toBe(2027)
  })

  it('falls back to the newest year when no year has inputs', () => {
    expect(defaultTaxYear([row(2025, 0), row(2026, 0)])?.year).toBe(2026)
  })

  it('does not depend on the order of the list', () => {
    expect(defaultTaxYear([row(2027, 0), row(2024, 5), row(2026, 21), row(2025, 21)])?.year).toBe(2026)
  })

  it('is undefined for an empty list', () => {
    expect(defaultTaxYear([])).toBeUndefined()
  })
})
