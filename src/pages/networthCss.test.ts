import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// jsdom has no layout and no container queries: the Accounts tab's two-column layout is pinned as
// text here (2026-12-16 secondary tabs spec §2).

/** Comments out, whitespace flattened: a pin survives a re-indent and a comment moving. */
const flat = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')

const css = flat(readFileSync(path.resolve(__dirname, 'NetWorthPage.css'), 'utf8'))

/** The body of the first `@container page (min-width: 1100px)` block. */
function wide(): string {
  const start = css.indexOf('@container page (min-width: 1100px) {')
  expect(start).toBeGreaterThan(-1)
  let depth = 0
  for (let i = css.indexOf('{', start); i < css.length; i++) {
    if (css[i] === '{') depth++
    if (css[i] === '}' && --depth === 0) return css.slice(start, i + 1)
  }
  throw new Error('unclosed @container block')
}

describe('NetWorthPage.css — Accounts: one way to pick, one inspector (spec §2)', () => {
  it('stands the picker left and the inspector right, sticky under the page header, when wide', () => {
    const block = wide()
    expect(block).toContain('.networth-page .networth-accounts-tab { grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); align-items: start; }')
    expect(block).toContain('.networth-page .networth-accounts-tab > .networth-accounts { grid-column: 1; grid-row: 1; }')
    expect(block).toContain('.networth-page .networth-accounts-tab > .chart-card-slot { grid-column: 2; grid-row: 1; position: sticky; top: calc(var(--sticky-inset, 0px) + .8rem); }')
  })

  it('hides "View comparison ↑" only when wide, where the chart never leaves the screen', () => {
    expect(wide()).toContain('.networth-accounts-tab .networth-jump { display: none; }')
    expect(css.replace(wide(), '')).not.toMatch(/\.networth-jump \{[^}]*display: none/)
  })

  it('lowers TableScroll’s cap so the tab fits one screen, never below its floor or above its ceiling', () => {
    expect(wide()).toContain('.networth-accounts-tab .networth-accounts .table-scroll { max-height: clamp(420px, calc(100dvh - 440px), 720px); }')
  })

  it('lays the wide table out on fixed columns with wrapping numeric heads: no sideways scroll', () => {
    const block = wide()
    expect(block).toContain('.networth-accounts-tab .networth-accounts .data-table { table-layout: fixed; }')
    expect(block).toContain('.networth-accounts-tab .networth-accounts .data-table thead th { white-space: normal;')
    for (const [child, width] of [[2, 101], [3, 101], [4, 91], [5, 66], [6, 82]]) {
      expect(block).toMatch(new RegExp(`thead th:nth-child\\(${child}\\)[^{]*\\{ width: ${width}px; \\}`))
    }
    expect(block).toContain('.networth-accounts-tab .networth-accounts .col-identity { width: auto; max-width: none; white-space: normal; }')
  })

  it('stands the Accounts skeleton in the same two columns, the chart ghost on the right', () => {
    const block = wide()
    expect(block).toContain('.networth-page .page-skeleton > p + .card-grid > :first-child { grid-column: 2; grid-row: 1; }')
    expect(block).toContain('.networth-page .page-skeleton > p + .card-grid > :last-child { grid-column: 1; grid-row: 1; }')
  })

  it('leads the toolbar with the search, which takes the room the selects leave', () => {
    expect(css).toContain('.account-tools > .comparison-picker-bare { flex: 1 1 14rem; width: auto; }')
    expect(wide()).toContain('.networth-accounts-tab .account-tools > .comparison-picker-bare { flex: 1 1 0; min-width: 0; }')
  })

  it('draws the read-out with tokens only, and a phone-width two-line row', () => {
    expect(css).toContain('.networth-compare { margin-top: .9rem; padding-top: .8rem; border-top: 1px solid var(--rule); }')
    expect(css).toContain('.networth-compare-remove button:is(:hover, :focus-visible) { color: var(--text); background: var(--surface-2); }')
    // A touch target big enough for a finger where the pointer is coarse.
    expect(css).toMatch(/@media \(pointer: coarse\) \{[^@]*\.networth-compare-remove button \{ width: 44px; height: 44px; \}/)
    expect(css).toContain('@container page (max-width: 620px) { .networth-compare .data-table, .networth-compare tbody { display: block; }')
    const rules = css.match(/\.networth-compare[^{]*\{[^}]*\}/g) ?? []
    expect(rules.join(' ')).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i)
  })
})
