import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Comments out, whitespace flattened (chartFillCss.test.ts's idiom). jsdom computes none of these rules;
// what they look like is checked in a browser, what they promise is pinned here (2026-12-15 calmer chart cards).
const flat = (file: string) =>
  readFileSync(path.join(__dirname, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')

const PANELS = flat('panels.css')
const CHART = flat('chartInteractions.css')
const REFINED = flat(path.join('..', 'theme', 'refined.css'))
const TOOL = '.chart-card .chart-card-utility .button.chart-tool'
const ruleOf = (css: string, selector: string) => {
  const at = css.indexOf(`${selector} {`)
  expect(at, selector).toBeGreaterThanOrEqual(0)
  return css.slice(at, css.indexOf('}', at) + 1)
}

describe('chart tools: icon squares, quiet at rest (panels.css)', () => {
  it('gives a fine pointer a 32px square and a finger 44px', () => {
    const rest = ruleOf(PANELS, TOOL)
    expect(rest).toContain('inline-size: 32px;')
    expect(rest).toContain('block-size: 32px;')
    expect(rest).toContain('padding: 0;')
    expect(PANELS).toContain(`@media (pointer: coarse) { ${TOOL} { inline-size: 44px; block-size: 44px; } }`)
  })

  it('draws no border and no fill until hover, keyboard focus, pressed or open', () => {
    const rest = ruleOf(PANELS, TOOL)
    expect(rest).toContain('border: 1px solid transparent;')
    expect(rest).toContain('background: transparent;')
    expect(rest).toContain('box-shadow: none;')
    expect(rest).toContain('color: var(--muted);')
    const lit = ruleOf(PANELS, `${TOOL}:is(:hover, :focus-visible), ${TOOL}:is([aria-pressed='true'], [aria-expanded='true'])`)
    expect(lit).toContain('border-color: transparent;')
    expect(lit).toMatch(/background: var\(--accent-wash/)
    // The box never changes with the state: no size, padding or border width in the lit rule.
    expect(lit).not.toMatch(/size|padding|border:|border-width/)
  })

  it('reserves the tools row at the touch size, so the plot does not drop as the tools land', () => {
    expect(PANELS).toContain('.chart-card { --m-header-row: 15px; --m-header-controls: 30px; --m-export-row: 34px; --m-caption-row: 26px; }')
    expect(PANELS).toContain('@media (pointer: coarse) { .chart-card { --m-export-row: 44px; } }')
  })

  it('animates the light only where motion is welcome, from the tokens', () => {
    const motion = PANELS.match(/@media \(prefers-reduced-motion: no-preference\) \{ \.chart-card \.chart-card-utility \.button\.chart-tool \{[^}]*\}/)?.[0] ?? ''
    expect(motion).toContain('var(--t-fast) var(--ease-out)')
  })

  it('packs the tools to the right edge, and refined.css no longer restyles or hides their icons', () => {
    expect(CHART).toMatch(/\.chart-card-utility \{[^}]*justify-content: flex-end;/)
    expect(REFINED).not.toContain('.chart-card-utility .button')
  })
})

describe('the zoom hint over the plot (panels.css)', () => {
  it('lies over the plot corner, takes no pointer, and is hidden at rest', () => {
    expect(ruleOf(PANELS, '.chart-plot-zoomable')).toContain('position: relative;')
    const rest = ruleOf(PANELS, '.chart-zoom-hint')
    expect(rest).toContain('position: absolute;')
    expect(rest).toContain('pointer-events: none;')
    expect(rest).toContain('opacity: 0;')
    expect(rest).toContain('visibility: hidden;')
    expect(PANELS).not.toContain('--m-zoom-row')
  })

  it('shows on plot hover (where there is hover) or keyboard focus in the card, fading on the tokens', () => {
    expect(PANELS).toContain('@media (hover: hover) { .chart-plot-zoomable:hover > .chart-zoom-hint { opacity: 1; visibility: visible; } }')
    expect(PANELS).toContain('.chart-card:has(:focus-visible) .chart-zoom-hint { animation: none; opacity: 1; visibility: visible; }')
    expect(PANELS).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{ \.chart-zoom-hint \{ transition: opacity var\(--t-fast\) var\(--ease-out\)/)
  })

  it('greets the pointer and then leaves, so the axis label under it comes back; it stays put where motion is unwelcome', () => {
    expect(PANELS).toContain('@media (hover: hover) and (prefers-reduced-motion: no-preference) { .chart-plot-zoomable:hover > .chart-zoom-hint { animation: zoom-hint-greet calc(var(--t-flash) * 5) var(--ease-out) both; } }')
    expect(PANELS).toContain('@keyframes zoom-hint-greet { 0% { opacity: 0; visibility: visible; } 5%, 90% { opacity: 1; visibility: visible; } 100% { opacity: 0; visibility: hidden; } }')
    // The greeting is declared before the focus rule, which switches it off: focus holds the caption.
    expect(PANELS.indexOf('zoom-hint-greet calc')).toBeLessThan(PANELS.indexOf('.chart-card:has(:focus-visible) .chart-zoom-hint'))
  })

  it('on touch, stands the pinch line until the first zoom, then removes it', () => {
    const touch = PANELS.slice(PANELS.lastIndexOf('@media (pointer: coarse) {'))
    expect(touch).toContain('.chart-zoom-hint .zoom-touch { display: inline; }')
    expect(touch).toContain('.chart-zoom-hint:not([data-zoomed]) { opacity: 1; visibility: visible; }')
    expect(touch).toContain('.chart-zoom-hint[data-zoomed] { display: none; }')
  })
})
