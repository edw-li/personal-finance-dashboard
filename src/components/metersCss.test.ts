import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Comments out, whitespace flattened (motionCss.test.ts's idiom).
const read = (p: string) =>
  readFileSync(path.join(__dirname, p), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
const CSS = read('meters.css')

const MOTION = '@media (prefers-reduced-motion: no-preference) {'
const GATE = ".page-frame-body[data-arrival='fresh'] [data-stagger] "

/** Every rule in a flat block of CSS, as [selector, declarations]. */
function rules(block: string): [string, string][] {
  const out: [string, string][] = []
  let depth = 0
  let from = 0
  let selector = ''
  for (let i = 0; i < block.length; i += 1) {
    if (block[i] === '{') {
      if (depth === 0) selector = block.slice(from, i).trim()
      depth += 1
    } else if (block[i] === '}') {
      depth -= 1
      if (depth === 0) {
        out.push([selector, block.slice(block.indexOf('{', from) + 1, i).trim()])
        from = i + 1
      }
    }
  }
  return out
}

describe('meters on the charts’ clock (meters.css)', () => {
  const start = CSS.indexOf(MOTION)
  const outside = CSS.slice(0, start)
  // The media block is the last thing in the file; its body is everything up to the final brace.
  const inside = CSS.slice(start + MOTION.length, CSS.lastIndexOf('}'))

  it('registers the sweep as a number that inherits and rests at "arrived"', () => {
    // inherits: a track's sweep is read by the fills drawn on it. initial-value 1: an element
    // outside an arrival, or in a browser that drops the animation, is simply finished.
    expect(outside).toContain("@property --meter-sweep { syntax: '<number>'; inherits: true; initial-value: 1; }")
  })

  it('keeps every moving part inside the motion query, so reduced motion draws finished meters', () => {
    expect(start).toBeGreaterThan(-1)
    expect(outside).not.toMatch(/animation|transition|clip-path|opacity/)
    expect(CSS.trimEnd().endsWith('} }')).toBe(true)
  })

  it('holds a drawing back only during an arrival, inside a group that began in view', () => {
    const held = rules(inside).filter(([sel, body]) => !sel.startsWith('@') && /clip-path|animation|opacity/.test(body))
    expect(held.length).toBeGreaterThanOrEqual(7)
    for (const [selector] of held) expect(selector.startsWith(GATE), selector).toBe(true)
  })

  it('times the sweep and the glide from the motion tokens, on the charts’ easing', () => {
    // Two thirds of a chart's entrance, rows a beat apart: six rows end as a 640 ms line does.
    expect(inside).toContain(
      'animation: meter-arrive calc(var(--t-arrive) * 0.66) var(--ease-in-out) calc(var(--meter-i, 0) * var(--t-arrive) * 0.055) backwards;',
    )
    expect(inside).toContain('@keyframes meter-arrive { from { --meter-sweep: 0; } to { --meter-sweep: 1; } }')
    expect(inside).toContain('transition: width var(--t-roll) var(--ease-in-out);')
    // The pace runs carry the same glide beside the hover transition they already had.
    expect(read('paycheck/pace.css')).toContain('width var(--t-roll) var(--ease-in-out), left var(--t-roll) var(--ease-in-out)')
  })

  it('uncovers a fill by clipping it, never by resizing it', () => {
    // A width would fight the value-change glide and move the hover bands; the clip leaves the
    // fill its true size. Open above and below so a band taller than the bar is not cut.
    for (const [selector, body] of rules(inside)) {
      if (selector.startsWith('@') || !selector.startsWith(GATE)) continue
      expect(body, selector).not.toMatch(/(^|[;\s])(width|max-width|transform|scale)\s*:/)
    }
    expect(inside).toContain('clip-path: inset(-1rem calc((1 - var(--meter-sweep)) * 100%) -1rem 0);')
    // A fall runs left from the centre line, so it is uncovered from its right edge.
    expect(inside).toContain(
      `${GATE}.movement-track > .is-down { clip-path: inset(-1rem 0 -1rem calc((1 - var(--meter-sweep)) * 100%)); }`,
    )
  })

  it('counts a row among its siblings in six steps, and sweeps only a long table’s first ten rows', () => {
    for (let i = 2; i <= 6; i += 1) expect(inside).toContain(`:nth-child(${i}) { --meter-i: ${i - 1}; }`)
    expect(inside).toContain(':nth-child(n+7) { --meter-i: 6; }')
    expect(inside).toContain(`${GATE}tr:nth-child(n+11) .portfolio-weight-track { animation: none; }`)
  })

  it('is loaded by the frame that sets the arrival mark', () => {
    expect(readFileSync(path.join(__dirname, 'shell/PageFrame.tsx'), 'utf8')).toContain("import '../meters.css'")
  })
})
