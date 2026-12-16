import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { READOUT_DECALS } from '../charts/readout'

// jsdom computes none of these rules; what they look like is checked in a browser, what they promise is pinned
// here (chartToolsCss.test.ts's idiom: comments out, whitespace flattened).
const CSS = readFileSync(path.join(__dirname, 'chartReadout.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')
/** The rule whose WHOLE selector is `selector` (not one that merely ends with it). */
const ruleOf = (selector: string) => {
  const after = CSS.indexOf(`} ${selector} {`)
  const start = CSS.startsWith(`${selector} {`) ? 0 : after === -1 ? -1 : after + 2
  expect(start, selector).toBeGreaterThanOrEqual(0)
  return CSS.slice(start, CSS.indexOf('}', start) + 1)
}

describe('the readout row (chartReadout.css)', () => {
  it('sets every figure in tabular monospace, so a reserved width in ch holds it exactly', () => {
    const figures = ruleOf('.chart-readout-figure, .chart-readout-share, .chart-readout-month')
    expect(figures).toContain('font-variant-numeric: tabular-nums;')
    expect(figures).toContain('monospace')
    expect(figures).toContain('white-space: nowrap;')
  })

  it('gives each figure slot its reserved width, and each item one fixed track, so no column moves the row', () => {
    expect(ruleOf('.chart-readout-item')).toContain('grid-template-columns: 12px minmax(0, 1fr) var(--readout-value) var(--readout-share);')
    // The track holds the longest name whole; a card narrower than one item keeps a single track.
    expect(ruleOf('.chart-readout-items')).toContain('minmax(min(100%, calc(12px + var(--readout-name) + var(--readout-value) + var(--readout-share) + 1.5rem)), 1fr)')
    expect(ruleOf('.chart-readout-month')).toContain('inline-size: var(--readout-head);')
    expect(ruleOf('.chart-readout-total .chart-readout-figure')).toContain('inline-size: var(--readout-total);')
    // A blank slot keeps its room.
    expect(ruleOf('.chart-readout [data-blank]')).toContain('visibility: hidden;')
    expect(ruleOf('.chart-readout-name')).toContain('text-overflow: ellipsis;')
  })

  it('keeps the swatches under forced colours, and wears each of echarts’ textures in order', () => {
    expect(ruleOf('.chart-readout-swatch')).toContain('forced-color-adjust: none;')
    READOUT_DECALS.forEach((_, index) => expect(CSS).toContain(`.chart-readout-swatch[data-decal='${index}'] { background-image:`))
  })

  it('moves only where motion is welcome, on the house clock', () => {
    const transitions = CSS.match(/transition:[^;]*;/g) ?? []
    expect(transitions).toEqual(['transition: background-color var(--t-fast) var(--ease-out);'])
    expect(CSS).toContain('@media (prefers-reduced-motion: no-preference) { .chart-readout-item { transition:')
  })

  it('shows where the keyboard is, on the items and on the plot', () => {
    expect(ruleOf('.chart-readout-item:focus-visible, .chart-readout-plot:focus-visible')).toContain('outline: 2px solid var(--accent);')
  })
})
