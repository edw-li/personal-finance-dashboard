import { describe, expect, it } from 'vitest'
import { COMPLETENESS_LABELS, formatCompleteness, formatComponentLabel, formatEvidenceValue, formatSelectionValue } from './metricReceipt'
import { formatUnit } from '../charts/tooltip'
import { formatPct } from './format'

// Reader-facing words for machine keys (2026-09-13 spec §5). The panel printed "Basis  complete"
// and "pre tax / post tax / liability" — the enum and the account-group keys leaking through.
describe('receipt labels', () => {
  it('maps every completeness value to a sentence', () => {
    expect(COMPLETENESS_LABELS).toEqual({
      complete: 'Complete',
      unreviewed_history: 'Includes months not yet reviewed',
      incomplete: 'Incomplete — some months missing',
      unavailable: 'Unavailable',
      mixed: 'Mixed sources',
      provisional: 'Provisional — recorded before its date',
      partial: 'Partial — some holdings unpriced',
      estimate: 'Estimate',
    })
    expect(formatCompleteness('mixed')).toBe('Mixed sources')
    expect(formatCompleteness('unreviewed_history')).toBe('Includes months not yet reviewed')
  })

  it('falls back to sentence case without underscores for a value the map has no words for', () => {
    // CashflowStrip and projectionDisplay pass their own vocabulary today.
    expect(formatCompleteness('partial_estimate')).toBe('Partial estimate')
    expect(formatCompleteness('scheduled_events')).toBe('Scheduled events')
    expect(formatCompleteness('estimated')).toBe('Estimated')
    // Exclusion reasons ride the same fallback and are already prose.
    expect(formatCompleteness('Take-home missing')).toBe('Take-home missing')
  })

  it('sentence-cases component labels, never prints an underscore, and leaves acronyms alone', () => {
    expect(formatComponentLabel('pre_tax')).toBe('Pre tax')
    expect(formatComponentLabel('post tax')).toBe('Post tax')
    expect(formatComponentLabel('liability')).toBe('Liability')
    expect(formatComponentLabel('HSA employer')).toBe('HSA employer')
    expect(formatComponentLabel('  living   spending ')).toBe('Living spending')
    expect(formatComponentLabel('')).toBe('')
  })

  it('formats values from here so the prompt and the panel agree on one notation', () => {
    expect(formatEvidenceValue('123.45', 'USD')).toBe('$123.45')
    expect(formatEvidenceValue('0.123456789', 'ratio', 7)).toBe('12.3456789%')
    expect(formatEvidenceValue(3, 'count')).toBe('3')
    expect(formatEvidenceValue(null)).toBe('Unavailable')
  })
})

describe('provisional balances (2026-09-23 spec §0.4(e))', () => {
  it('have their own words — never the sentence-case fallback', () => {
    expect(COMPLETENESS_LABELS.provisional).toBe('Provisional — recorded before its date')
    expect(formatCompleteness('provisional')).toBe('Provisional — recorded before its date')
  })
})

// 2026-12-09 dialog surfaces spec §3.5 (review C3): a chart selection's value prints exactly the
// string the chart's tooltip prints. The unit describes the series DATA; `precision` is the
// tooltip's fixed decimals.
describe('formatSelectionValue', () => {
  // Rounding edges included: halves, float products (0.0115 × 100), negatives, zero, large sums.
  const SWEEP = [0, 0.22, -0.035, 0.0115, 0.30602, 0.0005, 0.12345, 1, -1.5, 12.345, 0.125, 1234.565, -40, 237973.17, 1e-7, 99.95]

  it("prints a fraction the tooltip shows as 'percent' exactly as formatPct does", () => {
    for (const value of SWEEP) {
      expect(formatSelectionValue({ value, unit: 'ratio', precision: 1 })).toBe(formatUnit('percent', value))
    }
    expect(formatSelectionValue({ value: 0.22, unit: 'ratio', precision: 1 })).toBe('22.0%')
    expect(formatSelectionValue({ value: -0.035, unit: 'ratio', precision: 1 })).toBe('-3.5%')
  })

  it('prints 0–100 data the tooltip shows as formatPct(v / 100) the same way', () => {
    for (const value of SWEEP.map((v) => v * 100)) {
      expect(formatSelectionValue({ value, unit: 'percent', precision: 1 })).toBe(formatPct(value / 100, { signed: false }))
    }
    expect(formatSelectionValue({ value: 30.602, unit: 'percent', precision: 1 })).toBe('30.6%')
  })

  it("prints money and shares exactly as the tooltip's own units do", () => {
    for (const value of SWEEP) {
      expect(formatSelectionValue({ value, unit: 'USD' })).toBe(formatUnit('money', value))
      expect(formatSelectionValue({ value, unit: 'USD', precision: 2 })).toBe(formatUnit('money', value))
      expect(formatSelectionValue({ value, unit: 'count' })).toBe(formatUnit('shares', value))
    }
    expect(formatSelectionValue({ value: 1234.5, unit: 'USD', precision: 0 })).toBe('$1,235')
  })

  // Review P2 minor 8: a count's precision is the tooltip's fixed decimals, as money's and a ratio's are —
  // never a ceiling that drops a trailing zero.
  it('prints a count at exactly its precision', () => {
    expect(formatSelectionValue({ value: 25, unit: 'count', precision: 2 })).toBe('25.00')
    expect(formatSelectionValue({ value: 1234.5, unit: 'count', precision: 1 })).toBe('1,234.5')
    expect(formatSelectionValue({ value: 12.345, unit: 'count', precision: 0 })).toBe('12')
    expect(formatSelectionValue({ value: '260.0000', unit: 'count', precision: 4 })).toBe('260.0000')
  })

  it('keeps the receipt notation without a precision, and says what it cannot format', () => {
    expect(formatSelectionValue({ value: 0.123456789, unit: 'ratio' })).toBe(formatEvidenceValue(0.123456789, 'ratio'))
    expect(formatSelectionValue({ value: null, unit: 'ratio', precision: 1 })).toBe('Unavailable')
    expect(formatSelectionValue({ value: 'n/a', unit: 'USD', precision: 2 })).toBe('n/a')
    expect(formatSelectionValue({ value: '2026-08' })).toBe('2026-08')
  })
})
