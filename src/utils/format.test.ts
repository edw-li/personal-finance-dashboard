import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  escapeHtml,
  formatCurrency,
  formatCurrencyCompact,
  formatCurrencyWhole,
  outflowsLine,
  formatBytes,
  formatDate,
  formatDateTime,
  formatInstantDate,
  formatMonth,
  formatPct,
  formatPoints,
  formatShares,
  localDateKey,
} from './format'

describe('formatDateTime', () => {
  it('renders wall-clock stamps in twelve-hour local time', () => {
    // Offset-LESS date-times parse as LOCAL time (the ES spec), so these pins hold on
    // any runner timezone — which is exactly the rendering the formatter promises.
    expect(formatDateTime('2026-08-18T13:07:00')).toBe('Aug 18, 2026, 1:07 PM')
    expect(formatDateTime('2026-08-18T00:05:00')).toBe('Aug 18, 2026, 12:05 AM')
    expect(formatDateTime('2026-08-18T12:00:00')).toBe('Aug 18, 2026, 12:00 PM')
  })

  it('accepts offset-carrying stamps and renders them on the runner clock', () => {
    // The one formatter ALLOWED to new Date(iso): a full timestamp carries its zone, so
    // parsing is exact. The pin mirrors the same conversion rather than assuming a TZ.
    const iso = '2026-08-18T20:11:00+00:00'
    const at = new Date(iso)
    expect(formatDateTime(iso)).toContain(`, ${at.getFullYear()},`)
    expect(formatDateTime(iso)).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2} [AP]M$/)
  })

  it('dashes null and garbage', () => {
    expect(formatDateTime(null)).toBe('—')
    expect(formatDateTime(undefined)).toBe('—')
    expect(formatDateTime('not a time')).toBe('—')
  })
})

describe('formatCurrency', () => {
  it('formats server decimal strings', () => {
    expect(formatCurrency('1234.50')).toBe('$1,234.50')
    expect(formatCurrency('-50.00')).toBe('-$50.00')
    expect(formatCurrency(null)).toBe('—')
  })
  it('compacts large values', () => {
    expect(formatCurrencyCompact('1234567.89')).toBe('$1.23M')
    expect(formatCurrencyCompact('4500.00')).toBe('$4.5K')
    expect(formatCurrencyCompact('950.00')).toBe('$950')
  })
  // An all-zero series makes ECharts pick a 0..1 axis, and rounding printed that as the
  // ladder "$0 · $0 · $1 · $1" (2026-09-09 audit item 11).
  it('spends two decimals on values under a dollar', () => {
    expect(formatCurrencyCompact('0.20')).toBe('$0.20')
    expect(formatCurrencyCompact('-0.20')).toBe('-$0.20')
    expect(formatCurrencyCompact(0.25)).toBe('$0.25')
    expect(formatCurrencyCompact('0.999')).toBe('$1.00')
  })
  it('leaves a dollar and up, and zero itself, exactly as they were', () => {
    expect(formatCurrencyCompact('0.00')).toBe('$0')
    expect(formatCurrencyCompact('1.00')).toBe('$1')
    expect(formatCurrencyCompact('1.40')).toBe('$1')
    expect(formatCurrencyCompact(null)).toBe('—')
  })
})

describe('formatPoints', () => {
  it('keeps percentage point units separate from percentage ratios and avoids a signed zero', () => {
    expect(formatPoints(1.25)).toBe('1.3 pts')
    expect(formatPoints(-0.03)).toBe('0.0 pts')
    expect(formatPoints(1.25, { signed: true, decimals: 2, unit: false })).toBe('+1.25')
  })
})

describe('formatPct', () => {
  it('renders signed percentages from decimal-fraction strings', () => {
    expect(formatPct('0.068959')).toBe('+6.9%')
    expect(formatPct('-0.012000')).toBe('-1.2%')
    expect(formatPct('0.000000')).toBe('+0.0%')
    expect(formatPct(null)).toBe('—')
  })
  it('supports unsigned mode', () => {
    expect(formatPct('0.750000', { signed: false })).toBe('75.0%')
  })
})

describe('formatMonth', () => {
  it('renders ISO first-of-month as short label', () => {
    expect(formatMonth('2026-08-01')).toBe('Aug 2026')
  })
})

describe('escapeHtml', () => {
  it('escapes the five HTML specials', () => {
    expect(escapeHtml(`<b>&"'`)).toBe('&lt;b&gt;&amp;&quot;&#39;')
  })
})

describe('formatPct decimals option', () => {
  it('renders 2dp unsigned', () => {
    expect(formatPct('0.013', { signed: false, decimals: 2 })).toBe('1.30%')
  })
  it('keeps the 1dp signed default', () => {
    expect(formatPct('0.25')).toBe('+25.0%')
  })
})

describe('formatShares', () => {
  it('trims trailing zeros up to 6dp', () => {
    expect(formatShares('123.456000')).toBe('123.456')
    expect(formatShares('2500.000000')).toBe('2,500')
    expect(formatShares(null)).toBe('—')
  })
})

describe('formatDate', () => {
  it('formats ISO dates without UTC shift', () => {
    expect(formatDate('2026-08-14')).toBe('Aug 14, 2026')
    expect(formatDate(null)).toBe('—')
  })

  it('tolerates full ISO datetimes and unpadded days', () => {
    expect(formatDate('2026-08-14T00:00:00Z')).toBe('Aug 14, 2026')
    expect(formatDate('2026-03-01')).toBe('Mar 1, 2026')
  })
})

describe('formatBytes', () => {
  it('walks the units at base 1024 with one decimal past bytes', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2.0 KB')
    expect(formatBytes(123_456_789)).toBe('117.7 MB')
    expect(formatBytes(5 * 1024 ** 3)).toBe('5.0 GB')
  })

  it('answers a dash for the unrenderable', () => {
    expect(formatBytes(-1)).toBe('—')
    expect(formatBytes(Number.NaN)).toBe('—')
  })
})

describe('localDateKey / formatInstantDate', () => {
  // Pinned, because the whole point of these two is that they read an instant on the
  // LOCAL clock: on a UTC runner every assertion below would also hold of the naive
  // slice they exist to replace, and the test would prove nothing.
  beforeAll(() => vi.stubEnv('TZ', 'America/Los_Angeles'))
  afterAll(() => vi.unstubAllEnvs())

  it('reads the local day of an instant that has already crossed UTC midnight', () => {
    // The 23:30 PT nightly, stamped 06:30 the next morning in UTC.
    expect(localDateKey('2026-09-04T06:30:00+00:00')).toBe('2026-09-03')
    expect(formatInstantDate('2026-09-04T06:30:00+00:00')).toBe('Sep 3, 2026')
    // …and the naive text read, which is what they are here to stop.
    expect(formatDate('2026-09-04T06:30:00+00:00')).toBe('Sep 4, 2026')
  })

  it('pads the key to YYYY-MM-DD, the shape the arm box asks to be typed', () => {
    expect(localDateKey('2026-03-02T08:00:00+00:00')).toBe('2026-03-02')
    expect(formatInstantDate('2026-03-02T08:00:00+00:00')).toBe('Mar 2, 2026')
  })

  it('answers nothing for nothing, and for text that is not an instant', () => {
    expect(localDateKey(null)).toBeNull()
    expect(localDateKey('')).toBeNull()
    expect(localDateKey('not a date')).toBeNull()
    expect(formatInstantDate(null)).toBe('—')
    expect(formatInstantDate('not a date')).toBe('—')
  })
})

// A stat tile's delta amount (2026-09-25 polish spec §4.3): whole dollars, while the tile's value
// keeps its cents.
describe('formatCurrencyWhole', () => {
  it('rounds a server decimal string to whole dollars, signed the way formatCurrency signs', () => {
    expect(formatCurrencyWhole('126583.02')).toBe('$126,583')
    expect(formatCurrencyWhole('-2911.11')).toBe('-$2,911')
    expect(formatCurrencyWhole(1234.5)).toBe('$1,235')
    expect(formatCurrencyWhole('-1.5')).toBe('-$2')
  })

  // A tile's glyph and colour are read from the unrounded figure (utils/tone.ts), so a rounded "$0"
  // under a green ▲ would claim a movement and print none. Under a dollar the round is a lie
  // (formatCurrencyCompact's precedent): the cents stay; exact zero keeps its bare "$0".
  it('keeps the cents under a dollar, and prints exact zero as "$0"', () => {
    expect(formatCurrencyWhole('-0.49')).toBe('-$0.49')
    expect(formatCurrencyWhole('0.49')).toBe('$0.49')
    expect(formatCurrencyWhole('-0.5')).toBe('-$0.50')
    expect(formatCurrencyWhole(0.999)).toBe('$1.00')
    expect(formatCurrencyWhole(0)).toBe('$0')
    expect(formatCurrencyWhole('-0.00')).toBe('$0')
  })

  it('dashes a missing figure, like formatCurrency', () => {
    expect(formatCurrencyWhole(null)).toBe('—')
    expect(formatCurrencyWhole(undefined)).toBe('—')
    expect(formatCurrencyWhole('')).toBe('—')
  })
})

// A month's other outflows under a tile (2026-09-25 polish review): Spending's Living spending and the
// Review's Cash outflow say the same thing the same way — each named only when the month had it.
describe('outflowsLine', () => {
  it('names only the outflows a month had, in whole dollars', () => {
    expect(outflowsLine('5044.00', '0.00')).toBe('tax $5,044')
    expect(outflowsLine(0, 1200)).toBe('transfers $1,200')
    expect(outflowsLine('5044.00', '1200.40')).toBe('tax $5,044 · transfers $1,200')
    expect(outflowsLine('-12.00', 0)).toBe('tax -$12') // a refund is still a figure the month had
  })

  it('says so when there was neither, and counts a missing figure as none', () => {
    expect(outflowsLine('0.00', '0.00')).toBe('No tax or transfers')
    expect(outflowsLine(0, 0)).toBe('No tax or transfers')
    expect(outflowsLine(null, undefined)).toBe('No tax or transfers')
  })
})
