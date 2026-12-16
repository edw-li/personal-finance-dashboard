import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { ease } from '../charts/entrance/distance'
import { BUSY_DIM, MOTION_MS, REVEAL, SCRIM, cssMotionDeclarations, easeInOut, reducedMotionDeclarations } from './motion'

const srcDir = path.join(__dirname, '..')

/** Comments first, over the WHOLE file: a `}` parked inside one would truncate a block. */
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

const indexCss = stripComments(readFileSync(path.join(srcDir, 'index.css'), 'utf8'))

/** Declarations of the first block opened after `opener` — tokens.test.ts's idiom. */
function block(opener: string): string {
  const start = indexCss.indexOf(opener)
  if (start === -1) throw new Error(`no ${opener} in index.css`)
  const open = indexCss.indexOf('{', start)
  return indexCss.slice(open + 1, indexCss.indexOf('}', open))
}

it(':root carries every declaration motion.ts declares', () => {
  for (const d of cssMotionDeclarations()) expect(block(':root')).toContain(d)
})

// block() walks to the media query's `{` and the first `}`, which closes the nested :root.
it('reduce zeroes every duration and flattens the reveal', () => {
  const reduce = block('@media (prefers-reduced-motion: reduce)')
  for (const d of reducedMotionDeclarations()) expect(reduce).toContain(d)
})

// A tile's count-up and a meter's sweep arrive beside a chart; they keep its pace and length.
it('paces the marks beside a chart as the chart itself is paced', () => {
  for (let t = -0.1; t <= 1.1; t += 0.05) expect(easeInOut(t)).toBeCloseTo(ease(t), 12)
  // One line draws for 600ms and its end label follows; the slowest entrance is ~700ms.
  expect(MOTION_MS.arrive).toBeGreaterThanOrEqual(600)
  expect(MOTION_MS.arrive).toBeLessThanOrEqual(700)
  // A whole figure of nine places still settles well inside that.
  expect(MOTION_MS.roll + 8 * MOTION_MS.tick).toBeLessThan(MOTION_MS.arrive)
})

it('keeps cards at the viewport edge clearly brighter than loading content', () => {
  expect(Number(REVEAL.floor)).toBeGreaterThanOrEqual(0.9)
  expect(Number(REVEAL.floor) - Number(BUSY_DIM)).toBeGreaterThanOrEqual(0.2)
  expect(block('@media (prefers-reduced-motion: reduce)')).not.toContain('--busy-dim')
})

// The scrim pair (spec §4b). The height is the ONE number three places must agree on: how
// tall the fade is, how far into the scroll the top one has finished arriving, and how far
// from the end the bottom one starts leaving — panels.css reads the token in all three, so
// they cannot drift. Alpha is a strength dial and nothing else: it multiplies the
// page-coloured end of the gradient, never the geometry, which is why it stays a bare number
// here instead of a colour someone could later type by hand.
it('states the scrim height once and its alpha as a plain multiplier', () => {
  expect(SCRIM.height).toMatch(/^\d+px$/)
  expect(Number(SCRIM.alpha)).toBeGreaterThan(0)
  expect(Number(SCRIM.alpha)).toBeLessThanOrEqual(1)
  expect(block(':root')).toContain(`--scrim-h: ${SCRIM.height};`)
  expect(block(':root')).toContain(`--scrim-alpha: ${SCRIM.alpha};`)
  // Deliberately absent from the reduce block: reduced motion switches the scrims OFF
  // outright (`display: none`, panels.css §4b), and a second, weaker way of saying the same
  // thing would only invite the two to disagree.
  expect(block('@media (prefers-reduced-motion: reduce)')).not.toContain('--scrim-')
})

/** Every stylesheet under src/, walked by hand — node 18.12 has no recursive readdirSync. */
function stylesheets(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) return stylesheets(full)
    return full.endsWith('.css') ? [full] : []
  })
}

// A duration slot is either a --t-* token or a literal time; whichever comes FIRST in a
// layer is the duration, and anything after it is a delay (`… var(--t-page) ease 300ms`).
const SLOT = /var\(--t-[\w-]*\)|\d*\.?\d+m?s(?![\w-])/g

// The sweep that makes the token scale stick: a hard-coded `160ms` can never come back,
// because there is nowhere to put it. `infinite` is exempt on purpose — a spinner's period
// is a RATE, and a token the reduce block zeroes would freeze it mid-turn (spec §1).
it('no stylesheet states a finite duration as a literal', () => {
  const offenders: string[] = []
  for (const file of stylesheets(srcDir)) {
    const css = stripComments(readFileSync(file, 'utf8'))
    for (const [, prop, value] of css.matchAll(/(animation|transition)(?:-duration)?\s*:\s*([^;{}]+);/g)) {
      for (const layer of value.split(',')) {
        if (/\binfinite\b/.test(layer)) continue
        const first = layer.match(SLOT)?.[0]
        if (first !== undefined && !first.startsWith('var(')) {
          offenders.push(`${path.relative(srcDir, file)} — ${prop}: ${layer.trim()}`)
        }
      }
    }
  }
  expect(offenders).toEqual([])
})

// 2026-09-23 spec §C11 (shell F10, charts F8): at 120px and full strength the scrims washed out
// the Overview's Year-to-date figures at rest, and at 1280×800 the sticky row plus both scrims
// covered 44 % of the window. A hint that there is more, never a veil over what is there.
it('keeps the scrims a hint, never a veil: at most 32px deep and half strength', () => {
  expect(Number.parseInt(SCRIM.height, 10)).toBeLessThanOrEqual(32)
  expect(Number(SCRIM.alpha)).toBeLessThanOrEqual(0.5)
})
