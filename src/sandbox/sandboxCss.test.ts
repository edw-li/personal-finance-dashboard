import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Comments out, whitespace flattened (tileRowCss.test.ts's idiom): a pin survives a re-indent and a
// comment moving, and fails only when a declaration changes. jsdom lays nothing out and resolves no
// container query, so the stylesheet's text is what can be held to the spec.
const CSS = readFileSync(path.join(__dirname, 'sandbox.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')

const rule = (selector: string) => {
  const at = CSS.indexOf(`} ${selector} {`)
  if (at < 0) throw new Error(`sandbox.css has no rule for ${selector}`)
  return CSS.slice(at + 2, CSS.indexOf('}', at + 2) + 1)
}

describe('Keep this scenario (2026-12-16 secondary tabs spec §7)', () => {
  it('opens the footer with a hairline and lets its controls wrap when narrow', () => {
    const keep = rule('.sandbox-keep')
    expect(keep).toContain('border-top: 1px solid var(--rule);')
    expect(keep).toContain('flex-wrap: wrap;')
    expect(rule('.sandbox-pins')).toContain('flex-wrap: wrap;')
  })

  // The bar is one line at desktop widths: inside the form the name box flexes rather than the
  // button wrapping under it; only the pin-limit hint may break onto its own line.
  it('keeps the name box and Pin this scenario on one line, the limit hint on its own', () => {
    expect(rule('.sandbox-pin-form')).toContain('flex-wrap: nowrap;')
    const box = rule('.sandbox-pin-form .field-input')
    expect(box).toContain('flex: 1 1 10rem;')
    expect(box).toContain('min-width: 7rem;')
    expect(rule('.sandbox-pins .field-input')).toContain('max-width: 220px;')
    expect(rule('.sandbox-pin-form:has(> .drill-hint)')).toContain('flex-wrap: wrap;')
    expect(rule('.sandbox-pin-form > .drill-hint')).toContain('flex-basis: 100%;')
  })

  it('draws the label as a muted, upper-case caption that never breaks', () => {
    const label = rule('.sandbox-keep-label')
    expect(label).toContain('text-transform: uppercase;')
    expect(label).toContain('color: var(--muted);')
    expect(label).toContain('white-space: nowrap;')
  })

  it('sends the pinned count to the far end of the bar', () => {
    expect(rule('.sandbox-pins > .drill-hint')).toContain('margin: 0 0 0 auto;')
  })

  // Guards a precondition only: below 900px the preview card dissolves into the sticky summary and
  // the details box, which is why the footer lives in the details box. The DOM test in
  // SandboxPanel.test.tsx (the group is never inside .sandbox-summary) is the real guarantee.
  it('still dissolves the preview card below 900px', () => {
    expect(CSS).toContain('.sandbox-workspace > .sandbox-preview { display: contents; }')
  })
})
