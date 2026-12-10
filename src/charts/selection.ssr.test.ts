// @vitest-environment node
// The colour a click carries (2026-12-09 dialog polish spec §8.1, D42), ASKED of the real engine by
// motion.ssr.test.ts's means: SSR mode builds echarts' real models without a canvas. A click's params are built
// by the series model's `getDataParams` — the very call colorAt reads back with — so this is where the dot is
// checked against what echarts draws, not against params a jsdom test made up.
import { describe, expect, it } from 'vitest'
import { SVGRenderer } from 'echarts/renderers'
import type { AllocationData } from '../api/allocation'
import type { EChartsInstance } from '../components/EChart'
import { esppPriceOption, PURCHASES } from '../components/espp/esppChartOptions'
import { exposureOption, heatTreemapOption } from '../components/portfolio/allocationChartOptions'
import { DARK, LIGHT } from '../theme/tokens'
import type { EsppLotOut, HoldingOut } from '../types/api'
import { echarts, registerThemeVersion } from './echarts'
import type { EChartsOption } from './echarts'
import { lightFromDark, recolorOption } from './recolor'
import { colorAt, colorOf } from './selection'
import { OTHER_SERIES_COLOR, PALETTE, SURFACE } from './theme'

echarts.use([SVGRenderer])

interface DrawnSeries {
  getData(): { count(): number; getRawIndex(index: number): number; getName(index: number): string }
  getDataParams(index: number): Record<string, unknown>
}

/** Draws `option` — dark, the registered 'finance' theme; or light, recoloured and themed as EChart does it — and
 *  names, per element of `seriesIndex`, the colour a click on it carries and the one colorAt reads back for it. */
function dots(option: EChartsOption | null, seriesIndex = 0, theme: 'dark' | 'light' = 'dark'): Map<string, { click?: string; readBack?: string }> {
  if (option === null) throw new Error('no option')
  const chart = echarts.init(null, theme === 'light' ? registerThemeVersion('light', 1) : 'finance', { ssr: true, renderer: 'svg', width: 600, height: 400 })
  try {
    chart.setOption(theme === 'light' ? recolorOption(option, lightFromDark) as EChartsOption : option, { notMerge: true })
    const series = (chart as unknown as { getModel(): { getSeriesByIndex(index: number): DrawnSeries } }).getModel().getSeriesByIndex(seriesIndex)
    const data = series.getData()
    const out = new Map<string, { click?: string; readBack?: string }>()
    for (let index = 0; index < data.count(); index += 1) {
      out.set(data.getName(index), {
        click: colorOf(series.getDataParams(index)),
        readBack: colorAt(chart as unknown as EChartsInstance, { seriesIndex, dataIndex: data.getRawIndex(index) }),
      })
    }
    return out
  } finally {
    chart.dispose()
  }
}

const ALLOCATION: AllocationData = {
  by: 'asset_class', scope_key: 'household', total_market_value: '900.00', as_of: '2026-09-10T00:00:00Z',
  latest_quote_at: '2026-09-10T00:00:00Z', source_href: '/portfolio?section=holdings',
  slices: [
    { key: 'equity', label: 'Equity', market_value: '600.00', weight_pct: '0.6667', holdings: 2, is_unknown: false, members: [] },
    { key: '__unknown__', label: 'Unknown', market_value: '300.00', weight_pct: '0.3333', holdings: 1, is_unknown: true, members: [] },
  ],
  coverage: { holding_count: 3, priced_count: 3, unpriced_count: 0, classified_count: 2, classified_market_value: '600.00',
    unknown_market_value: '300.00', classified_weight_pct: '0.6667', unpriced_holdings: [], warnings: [] },
  target_set: null, draft_target_set: null, drift: [],
}

const holding = (ticker: string, industry: string, marketValue: string, unrealizedPct: string): HoldingOut => ({
  security_id: ticker.charCodeAt(0), ticker, name: `${ticker} Corp`, industry, holding_type: 'stock',
  is_manual_priced: false, shares: '10', avg_cost: '20.00', cost_basis: '200.00', price: '30.00',
  quoted_at: '2026-09-10T20:00:00Z', price_source: 'yfinance', day_change_pct: '0.0100', day_change_amount: '3.00',
  market_value: marketValue, weight_pct: '0.3333', unrealized_gl: '100.00', unrealized_gl_pct: unrealizedPct, realized_gl: '0.00',
  dividends_collected: '0.00', annual_dividend: '0.00', annual_income: '0.00', yield_pct: '0', yoc_pct: '0',
  xirr_pct: '0.05', accounts: ['Brokerage'], warnings: [],
})

describe('the colour a click carries, asked of the real engine (D42)', () => {
  it("gives the Allocation donut's slices the colours the donut draws them in", () => {
    const slices = dots(exposureOption(ALLOCATION))
    expect(slices.get('Equity')).toEqual({ click: PALETTE[0], readBack: PALETTE[0] })
    expect(slices.get('Unclassified')).toEqual({ click: OTHER_SERIES_COLOR, readBack: OTHER_SERIES_COLOR })
  })

  it("gives a heat treemap tile its performance's colour from the ramp — never the surface border round it", () => {
    const tiles = dots(heatTreemapOption([
      holding('LUMA', 'Semiconductors', '400.00', '0.2500'),
      holding('ORBT', 'Semiconductors', '300.00', '-0.3000'),
      holding('KELP', 'Food', '200.00', '0.0200'),
    ], 'unrealized'))
    const gain = tiles.get('LUMA')
    const loss = tiles.get('ORBT')
    for (const tile of [gain, loss, tiles.get('KELP')]) {
      expect(tile?.click).toMatch(/^rgba\(/)
      expect(tile?.click).not.toBe(SURFACE)
      expect(tile?.readBack).toBe(tile?.click)
    }
    expect(gain?.click).not.toBe(loss?.click)
  })
})

/** An invented ESPP lot: bought on `purchase`, and sold or still held. */
const lot = (id: number, purchase: string, sold: string | null): EsppLotOut => ({
  id, purchase_date: purchase, qualifying_date: '2027-01-15', shares: '12.0000', subscription_price: '20.00000',
  purchase_fmv: '24.00000', purchase_price: '17.00000', sold_date: sold, sold_price: sold === null ? null : '30.00000',
  notes: null, cost_basis: '204.00', market_value: '360.00', gain_amount: '156.00', gain_pct: '0.764706',
  qualified: false, days_until_qualified: sold === null ? 120 : null, is_sold: sold !== null, avg_paid_to_date: '17.00000',
})

describe("a hollow marker's dot, asked of the real engine (D42)", () => {
  // ESPP's price chart draws a sold lot's purchase hollow: `color: SURFACE, borderColor: PALETTE[1]`. The dot is
  // its border, in either theme — never the surface it is filled with.
  const option = esppPriceOption({
    points: [
      { d: '2026-01-14', c: '22.0000' }, { d: '2026-01-15', c: '23.5000' }, { d: '2026-01-16', c: '24.0000' },
      { d: '2026-07-15', c: '27.0000' }, { d: '2026-07-16', c: '28.5000' },
    ],
    offerings: [{ id: 1, offering_start: '2025-07-01', subscription_price: '20.00000', notes: null }],
    lots: [lot(1, '2026-01-15', null), lot(2, '2026-07-15', '2026-07-16')],
  })
  const purchases = (option?.series as { name?: string }[] | undefined)?.findIndex((series) => series.name === PURCHASES) ?? -1

  it('dots a sold purchase in its border and a held one in its fill, under the dark theme', () => {
    expect(purchases).toBeGreaterThan(-1)
    const markers = [...dots(option, purchases).values()]
    expect(markers).toEqual([
      { click: DARK.palette[1], readBack: DARK.palette[1] },
      { click: DARK.palette[1], readBack: DARK.palette[1] },
    ])
  })

  it('and under the light theme, where the hollow fill is the light surface', () => {
    const markers = [...dots(option, purchases, 'light').values()]
    expect(markers).toEqual([
      { click: LIGHT.palette[1], readBack: LIGHT.palette[1] },
      { click: LIGHT.palette[1], readBack: LIGHT.palette[1] },
    ])
    expect(markers.map((marker) => marker.click)).not.toContain(LIGHT.surface)
  })
})
