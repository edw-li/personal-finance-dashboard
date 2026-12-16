import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// tileRowCss.test.ts's idiom: comments out, whitespace flattened, so a pin fails only when a
// declaration changes. jsdom lays nothing out and resolves no container query, so the stylesheet's
// text is what holds the trend to "takes no room, moves nothing, hides when there is none".
const flat = (file: string) =>
  readFileSync(path.join(__dirname, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')

const CSS = flat('tileTrend.css')
const PANELS = flat('panels.css')
const rule = (css: string, selector: string) => {
  const at = css.indexOf(`${selector} {`)
  if (at < 0) throw new Error(`no rule for ${selector}`)
  return css.slice(at, css.indexOf('}', at + selector.length) + 1)
}

describe('a tile’s trend', () => {
  it('takes no room in the tile: placed absolutely in the value line, inert to the pointer', () => {
    const trend = rule(CSS, '.stat-trend')
    expect(trend).toContain('position: absolute;')
    expect(trend).toContain('right: 0;')
    expect(trend).toContain('bottom: 0;')
    expect(trend).toContain('pointer-events: none;')
    // Its containing block is .stat-value, and said outright: a size container alone is not one
    // (browsers took layout containment out of container-type), and without this the trend fell to
    // the next positioned ancestor and lay over the delta line. The tile itself must stay out of
    // positioning and containment, or its subgrid would come apart.
    expect(rule(CSS, '.stat-value:has(> .stat-trend)')).toContain('position: relative;')
    expect(rule(PANELS, '} .stat-value')).toContain('container-type: inline-size;')
    expect(rule(PANELS, '} .stat-tile')).not.toMatch(/position|container/)
  })

  it('measures in the figure’s own digits, so it starts past the figure at any width', () => {
    const figure = (css: string) => /font-size: (min\([^;]*\));/.exec(css)?.[1]
    expect(figure(rule(CSS, '.stat-trend'))).toBe(figure(rule(PANELS, '} .stat-value-figure')))
    expect(figure(rule(CSS, '.stat-tile-hero .stat-trend'))).toBe(figure(rule(PANELS, '.stat-tile-hero .stat-value-figure')))
    expect(rule(CSS, '.stat-trend')).toContain('width: clamp(0px, 100cqi - var(--figure-ch) * 1ch - 1rem, 42cqi);')
    // Up through the header's bottom margin and no further.
    expect(rule(PANELS, '} .stat-header')).toContain('margin-bottom: 0.45rem;')
    expect(rule(CSS, '.stat-trend')).toContain('height: calc(1lh + 0.45rem);')
  })

  it('hides when the room is too narrow, and on a phone', () => {
    expect(rule(CSS, '.stat-trend')).toContain('container: stat-trend / inline-size;')
    expect(CSS).toContain('@container stat-trend (width < 4rem) { .stat-trend > * { display: none; } }')
    expect(CSS).toContain('@container stat-trend (width < 6.5rem) { .stat-trend-split { display: none; } }')
    expect(CSS).toContain('@container page (width < 660px) { .stat-trend { display: none; } }')
  })

  it('stays still and passes no verdict: no motion, and never the ink of a gain or a loss', () => {
    expect(CSS).not.toMatch(/transition|animation/)
    const colours = CSS.match(/(?:fill|stroke|background|color): [^;]+;/g) ?? []
    expect(colours.length).toBeGreaterThan(0)
    // Theme tokens only (both palettes define them), and of those only the chart's own series
    // hues, the accent for the latest mark and muted for the caption.
    for (const colour of colours) expect(colour).toMatch(/: (none|var\(--(muted|accent|chart-[147])\));$/)
    expect(CSS).not.toMatch(/--(positive|negative|warn)\b/)
  })
})
