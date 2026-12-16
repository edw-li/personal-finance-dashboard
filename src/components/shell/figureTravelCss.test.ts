import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { TRAVELLING_ATTRIBUTE } from './figureTravel'

// Comments out, whitespace flattened (motionCss.test.ts's idiom).
const CSS = readFileSync(path.join(__dirname, 'figureTravel.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')

/** The declarations of the rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  const start = CSS.indexOf(`${selector} {`)
  if (start === -1) throw new Error(`no rule for ${selector}`)
  return CSS.slice(CSS.indexOf('{', start) + 1, CSS.indexOf('}', start)).trim()
}

// The name lives on the attribute figureTravel.ts sets on one element at a time, never in markup.
it('gives the view-transition name only to the figure being captured', () => {
  expect(rule(`[${TRAVELLING_ATTRIBUTE}]`)).toBe('view-transition-name: headline-figure;')
  expect(CSS.match(/view-transition-name/g)).toHaveLength(1)
})

// The browser's default quarter second is replaced, from the motion tokens, for every group.
it('times the cross-fade and the figure from the motion tokens', () => {
  const all = rule('::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*)')
  expect(all).toContain('animation-duration: var(--t-xfade);')
  expect(all).toContain('animation-timing-function: var(--ease-out);')
  expect(
    rule('::view-transition-group(headline-figure), ::view-transition-old(headline-figure), ::view-transition-new(headline-figure)'),
  ).toBe('animation-duration: var(--t-page);')
})

it('stands still under reduced motion', () => {
  const reduce = CSS.slice(CSS.indexOf('@media (prefers-reduced-motion: reduce)'))
  expect(reduce).toContain('::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation: none; }')
})
