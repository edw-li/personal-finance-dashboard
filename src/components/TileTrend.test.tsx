import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import TileTrend from './TileTrend'

afterEach(cleanup)

/** The line's points in plot units, run by run — y grows DOWN the plot, as SVG's does. */
function linePoints(): [number, number][][] {
  const d = document.querySelector('.stat-trend-line')?.getAttribute('d') ?? ''
  return d
    .split('M')
    .filter(Boolean)
    .map((run) => run.split('L').map((pair) => pair.split(',').map(Number) as [number, number]))
}

function bars(): { y: number; height: number; now: boolean }[] {
  return [...document.querySelectorAll('.stat-trend-bar')].map((bar) => ({
    y: Number(bar.getAttribute('y')),
    height: Number(bar.getAttribute('height')),
    now: bar.classList.contains('is-now'),
  }))
}

describe('TileTrend', () => {
  it('draws a balance as a line ending in a stronger dot, hidden from assistive tech', () => {
    render(<TileTrend trend={{ kind: 'line', values: [10, 12, 11, 15] }} figure="$15.00" />)
    const trend = document.querySelector('.stat-trend') as HTMLElement
    expect(trend.getAttribute('aria-hidden')).toBe('true')
    expect(trend.querySelector('svg')?.getAttribute('focusable')).toBe('false')
    const [run] = linePoints()
    expect(run).toHaveLength(4)
    // The highest value at the top of the plot, the lowest at the bottom.
    expect(run[3][1]).toBeLessThan(run[0][1])
    expect(run[0][1]).toBeGreaterThan(run[2][1])
    // The dot is the latest point, the one the figure states.
    expect(document.querySelector('.stat-trend-now')?.getAttribute('d')).toBe(`M${run[3][0].toFixed(2)},${run[3][1].toFixed(2)}l0,0`)
    expect(document.querySelector('.stat-trend-bar')).toBeNull()
  })

  it('draws a falling signed series downward: more debt is lower', () => {
    // A liability, signed: -1,000 owed, then -1,500, then -2,400.
    render(<TileTrend trend={{ kind: 'line', values: [-1000, -1500, -2400] }} figure="-$2,400.00" />)
    const [run] = linePoints()
    expect(run[1][1]).toBeGreaterThan(run[0][1])
    expect(run[2][1]).toBeGreaterThan(run[1][1])
  })

  it('pins a flat line at mid-height rather than on the floor', () => {
    render(<TileTrend trend={{ kind: 'line', values: [5, 5, 5] }} figure="$5.00" />)
    expect(linePoints()[0].map(([, y]) => y)).toEqual([50, 50, 50])
  })

  it('draws money per month as bars on zero, the latest stronger, a negative month below zero', () => {
    render(<TileTrend trend={{ kind: 'bars', values: [300, -100, 200] }} figure="$200.00" />)
    const drawn = bars()
    expect(drawn.map((bar) => bar.now)).toEqual([false, false, true])
    // Bar 0 stands up from zero; bar 1 hangs down from the same zero.
    const zero = drawn[0].y + drawn[0].height
    expect(drawn[1].y).toBeCloseTo(zero, 6)
    expect(drawn[0].height).toBeGreaterThan(drawn[2].height)
    expect(document.querySelector('.stat-trend-line')).toBeNull()
  })

  it('draws a composition as one split bar, its parts named in order and sized by value', () => {
    render(
      <TileTrend
        trend={{ kind: 'split', parts: [{ label: 'Federal', value: 600 }, { label: 'State', value: 0 }, { label: 'Payroll', value: 300 }] }}
        figure="$900.00"
      />,
    )
    const split = document.querySelector('.stat-trend-split') as HTMLElement
    // A zero part is not a segment; the names are generated content, never the tile's text.
    expect(split.dataset.caption).toBe('Federal · Payroll')
    expect(split.textContent).toBe('')
    const parts = [...split.querySelectorAll<HTMLElement>('.stat-trend-part')]
    expect(parts.map((part) => part.style.flexGrow)).toEqual(['600', '300'])
  })

  it('draws nothing with fewer than three points, or a split of fewer than two parts', () => {
    const { container, rerender } = render(<TileTrend trend={{ kind: 'line', values: [1, 2] }} figure="$2.00" />)
    expect(container.innerHTML).toBe('')
    rerender(<TileTrend trend={{ kind: 'bars', values: [1, NaN, 2] }} figure="$2.00" />)
    expect(container.innerHTML).toBe('')
    rerender(<TileTrend trend={{ kind: 'split', parts: [{ label: 'Federal', value: 5 }, { label: 'State', value: 0 }] }} figure="$5.00" />)
    expect(container.innerHTML).toBe('')
    // A negative part has no honest place in a split.
    rerender(<TileTrend trend={{ kind: 'split', parts: [{ label: 'Federal', value: 5 }, { label: 'State', value: -1 }, { label: 'Payroll', value: 2 }] }} figure="$6.00" />)
    expect(container.innerHTML).toBe('')
  })

  it('tolerates values that are not numbers: a gap in the line, a missing bar, never NaN in a path', () => {
    render(<TileTrend trend={{ kind: 'line', values: [1, NaN, 3, Infinity, 4, 6] }} figure="$6.00" />)
    expect(linePoints().map((run) => run.length)).toEqual([1, 1, 2])
    expect(document.querySelector('.stat-trend')?.innerHTML).not.toContain('NaN')
    cleanup()
    render(<TileTrend trend={{ kind: 'bars', values: [1, NaN, 3, 4] }} figure="$4.00" />)
    expect(bars()).toHaveLength(3)
    expect(document.querySelector('.stat-trend')?.innerHTML).not.toContain('NaN')
    cleanup()
    // The latest point is missing: the dot marks the latest point there is.
    render(<TileTrend trend={{ kind: 'line', values: [1, 2, 3, NaN] }} figure="$3.00" />)
    expect(document.querySelector('.stat-trend-now')?.getAttribute('d')).not.toContain('NaN')
  })

  it('hands the stylesheet the figure’s width, so the trend keeps clear of it', () => {
    render(<TileTrend trend={{ kind: 'line', values: [1, 2, 3] }} figure="$123,456.78" />)
    const trend = document.querySelector('.stat-trend') as HTMLElement
    // "$" quiet and raised, six digits and a separator, ".78" quiet: see figure.test.ts.
    expect(Number(trend.style.getPropertyValue('--figure-ch'))).toBeCloseTo(0.72 + 7 + 3 * 0.62, 6)
  })
})
