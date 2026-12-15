import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { EsppLotsResponse, EsppModelerOut } from '../../types/api'
import PositionStrip, { STRIP_LABEL } from './PositionStrip'
import { ACME_LOTS, ACME_MODELER_2031, ACME_MODELER_2031_OVER } from '../../testing/esppPolicyFixtures'

afterEach(cleanup)

// The page test's own fixture figures (EsppPage.test.tsx): two held lots, two sold.
const lots: EsppLotsResponse = {
  espp_ticker: 'NVDA',
  current_price: '171.3100',
  quoted_at: '2026-08-15T20:00:00Z',
  lots: [],
  totals: {
    held: {
      lots: 2, shares: '501.0000', cost_basis: '20657.56', fmv_value: '62546.50',
      market_value: '85826.31', gain_amount: '65168.75', gain_pct: '3.154717',
      bargain_element: '41888.94', lookback_component: '38243.49', discount_component: '3645.45',
      appreciation: '23279.81', avg_paid: '41.23265',
    },
    sold: { lots: 2, shares: '529.0000', cost_basis: '21812.08', proceeds: '60740.00', gain_amount: '38927.92' },
  },
}
const unpriced: EsppLotsResponse = {
  ...lots,
  current_price: null,
  quoted_at: null,
  totals: {
    held: { ...lots.totals!.held, market_value: null, gain_amount: null, gain_pct: null, appreciation: null },
    sold: lots.totals!.sold,
  },
}
const modeler = {
  year: 2024,
  totals: { total_25k_value: '18917.13', out_of_pocket_cost: '16130.72', fmv_of_shares: '19200.00', remaining_25k: '6082.87' },
} as unknown as EsppModelerOut

const tiles = () => document.querySelectorAll('.kpi-row .stat-tile')
const ghosts = () => document.querySelectorAll('.kpi-row .stat-tile.skeleton-tile')

describe('PositionStrip', () => {
  it('ghosts the whole five-tile row while neither feed has answered', () => {
    render(<PositionStrip lots={null} lotsBusy modeler={null} modelerBusy modelerDirty={false} />)
    expect(screen.getByRole('status').textContent).toBe(STRIP_LABEL)
    expect(ghosts().length).toBe(5)
    expect(document.querySelector('.kpi-row')?.classList.contains('kpi-row-5')).toBe(true)
  })

  it('paints the four lot tiles and ghosts the $25k slot until the modeler lands', () => {
    render(<PositionStrip lots={lots} lotsBusy={false} modeler={null} modelerBusy modelerDirty={false} />)
    expect(tiles().length).toBe(5)
    expect(ghosts().length).toBe(1)
    expect(screen.getByText('Market value').closest('.stat-tile')?.textContent).toContain('$85,826.31')
    expect(screen.getByText('Purchase cost').closest('.stat-tile')?.textContent).toContain('$20,657.56')
    const gain = screen.getByText('Unrealized gain').closest('.stat-tile') as HTMLElement
    expect(gain.textContent).toContain('$65,168.75')
    expect(gain.textContent).toContain('+315.5%')
    expect(gain.querySelector('.stat-delta')?.className).toContain('stat-delta-positive')
    const shares = screen.getByText('Shares held').closest('.stat-tile') as HTMLElement
    expect(shares.textContent).toContain('501')
    expect(shares.textContent).toContain('2 lots')
  })

  it('paints the $25k tile and ghosts the four lot slots until the lots land', () => {
    render(<PositionStrip lots={null} lotsBusy modeler={modeler} modelerBusy={false} modelerDirty={false} />)
    expect(ghosts().length).toBe(4)
    // Nothing painted is being revalidated, so the row is not dimmed on top of the ghosts.
    expect(document.querySelector('.is-loading')).toBeNull()
    const tile = screen.getByText('$25k limit used — 2024').closest('.stat-tile') as HTMLElement
    expect(tile.textContent).toContain('$18,917.13')
    expect(tile.textContent).toContain('$6,083 left')
    // Five tiles, one row at 1440 (2026-09-13 polish spec §12; audit W2 — the fifth wrapped alone).
    expect(document.querySelector('.kpi-row')?.classList.contains('kpi-row-5')).toBe(true)
  })

  it('treats a lots payload without totals (a pre-batch snapshot) as not loaded yet', () => {
    render(<PositionStrip lots={{ ...lots, totals: undefined }} lotsBusy modeler={modeler} modelerBusy={false} modelerDirty={false} />)
    expect(ghosts().length).toBe(4)
  })

  it('says "no live quote" instead of a zero when the position is unpriced', () => {
    render(<PositionStrip lots={unpriced} lotsBusy={false} modeler={modeler} modelerBusy={false} modelerDirty={false} />)
    const value = screen.getByText('Market value').closest('.stat-tile') as HTMLElement
    expect(value.querySelector('.stat-value')?.textContent).toBe('—')
    expect(value.textContent).toContain('no live quote')
    const gain = screen.getByText('Unrealized gain').closest('.stat-tile') as HTMLElement
    expect(gain.querySelector('.stat-value')?.textContent).toBe('—')
    expect(gain.querySelector('.stat-delta')?.className).toContain('stat-delta-neutral')
    // Cost and shares never need a quote.
    expect(screen.getByText('Purchase cost').closest('.stat-tile')?.textContent).toContain('$20,657.56')
  })

  it('names the missing ticker when there is none', () => {
    render(<PositionStrip lots={{ ...unpriced, espp_ticker: null }} lotsBusy={false} modeler={modeler} modelerBusy={false} modelerDirty={false} />)
    expect(screen.getByText('Market value').closest('.stat-tile')?.textContent).toContain('no ESPP ticker configured')
  })

  it('renders nothing when both feeds failed with nothing to show — the banner speaks', () => {
    const { container } = render(<PositionStrip lots={null} lotsBusy={false} modeler={null} modelerBusy={false} modelerDirty={false} />)
    expect(container.innerHTML).toBe('')
  })

  it('prints em-dash lot tiles when the lots feed failed and the modeler answered', () => {
    render(<PositionStrip lots={null} lotsBusy={false} modeler={modeler} modelerBusy={false} modelerDirty={false} />)
    expect(tiles().length).toBe(5)
    // A ghost that never resolves promises a number that is not coming; the banner names why.
    expect(ghosts().length).toBe(0)
    for (const label of ['Market value', 'Purchase cost', 'Unrealized gain', 'Shares held']) {
      const tile = screen.getByText(label).closest('.stat-tile') as HTMLElement
      expect(tile.querySelector('.stat-value')?.textContent).toBe('—')
      expect(tile.querySelector('.stat-delta')?.textContent).toBe('')
    }
    expect(screen.getByText('$25k limit used — 2024').closest('.stat-tile')?.textContent).toContain('$18,917.13')
  })

  it('prints an em-dash $25k tile when the modeler failed and the lots answered', () => {
    render(<PositionStrip lots={lots} lotsBusy={false} modeler={null} modelerBusy={false} modelerDirty={false} />)
    expect(tiles().length).toBe(5)
    expect(ghosts().length).toBe(0)
    // No payload, so no year to name it by.
    const tile = screen.getByText('$25k limit used').closest('.stat-tile') as HTMLElement
    expect(tile.querySelector('.stat-value')?.textContent).toBe('—')
    expect(tile.querySelector('.stat-delta')?.textContent).toBe('')
    expect(screen.getByText('Market value').closest('.stat-tile')?.textContent).toContain('$85,826.31')
  })

  it('dims the row while a feed revalidates and carries the modeler dirty note', () => {
    render(<PositionStrip lots={lots} lotsBusy modeler={modeler} modelerBusy={false} modelerDirty />)
    expect(document.querySelector('.loading-dim.is-loading')).not.toBeNull()
    expect(screen.getByText(/Unsaved period edits below/).className).toBe('drill-hint')
  })

  // 2026-09-25 polish spec §4.4: the quote the strip is priced at, and what a held share cost — the two
  // tiles that stood bare beside three with second lines.
  it('puts the quote under Market value and the average cost under Purchase cost', () => {
    render(<PositionStrip lots={lots} lotsBusy={false} modeler={modeler} modelerBusy={false} modelerDirty={false} />)
    const delta = (label: string) => screen.getByText(label).closest('.stat-tile')?.querySelector('.stat-delta')?.textContent
    expect(delta('Market value')).toBe('NVDA $171.31')
    expect(delta('Purchase cost')).toBe('avg $41.23 / sh')
    // Whole dollars in a tile's delta (§4.3); the value keeps its cents.
    expect(delta('$25k limit used — 2024')).toBe('$6,083 left')
  })

  it('ghosts the strip as its own five-tile row', () => {
    render(<PositionStrip lots={null} lotsBusy modeler={null} modelerBusy modelerDirty={false} />)
    expect(document.querySelector('.kpi-row')?.className).toBe('kpi-row kpi-row-5 metric-strip')
  })
})

describe('PositionStrip — purchase cost (2026-12-06 spec §11)', () => {
  it('names the held cost Purchase cost, and says what it is not', () => {
    // A lot-only modeler year (quoted_at null, sources "mixed") must still paint cleanly.
    render(
      <PositionStrip lots={ACME_LOTS} lotsBusy={false} modeler={ACME_MODELER_2031} modelerBusy={false} modelerDirty={false} />,
    )
    expect(screen.queryByText('Cost basis')).toBeNull()
    const tile = screen.getByText('Purchase cost').closest('.stat-tile') as HTMLElement
    expect(tile.textContent).toContain('$8,173.60')
    fireEvent.click(within(tile).getByRole('button', { name: /^About What the 1099-B reports/ }))
    expect(screen.getByRole('tooltip').textContent).toContain('Form 8949 adjusts it')
    expect(document.body.textContent).not.toMatch(/Invalid Date|as of null|NaN/)
  })
})

describe('PositionStrip — room past the $25k limit', () => {
  it('reads $0 left and names the overage as a warning, never a negative figure', () => {
    // A recorded purchase over the limit counts in full, so the server's room is −41,880.00.
    render(
      <PositionStrip lots={ACME_LOTS} lotsBusy={false} modeler={ACME_MODELER_2031_OVER} modelerBusy={false} modelerDirty={false} />,
    )
    const tile = screen.getByText('$25k limit used — 2031').closest('.stat-tile') as HTMLElement
    expect(tile.textContent).toContain('$66,880.00')
    const delta = tile.querySelector('.stat-delta') as HTMLElement
    expect(delta.textContent).toBe('$0 left · over the limit by $41,880')
    expect(delta.className).toContain('stat-delta-warn')
    // A verdict, not a movement: no glyph.
    expect(delta.querySelector('.stat-delta-glyph')).toBeNull()
    expect(tile.textContent).not.toContain('-$')
  })
})
