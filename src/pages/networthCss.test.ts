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
  it('stands the picker left and the inspector right, filling the row, when wide', () => {
    const block = wide()
    // The row stretches the drill card's slot (the card fills it: ChartCard `fill`), so the two cards
    // end on one line; the list card keeps its own height.
    expect(block).toContain('.networth-page .networth-accounts-tab { grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); align-items: stretch; }')
    expect(block).toContain('.networth-page .networth-accounts-tab > .networth-accounts { grid-column: 1; grid-row: 1; align-self: start; }')
    expect(block).toContain('.networth-page .networth-accounts-tab > .chart-card-slot { grid-column: 2; grid-row: 1; }')
    // No sticky: a slot that fills its grid area has nowhere to travel (round 4).
    expect(block).not.toContain('position: sticky')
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
    // Wide enough for "$1,234,567.89" and "Liabilities".
    for (const [child, width] of [[2, 118], [3, 118], [4, 91], [5, 76], [6, 82]]) {
      expect(block).toMatch(new RegExp(`thead th:nth-child\\(${child}\\)[^{]*\\{ width: ${width}px; \\}`))
    }
    expect(block).toContain('.networth-accounts-tab .networth-accounts .col-identity { width: auto; max-width: none; white-space: normal; }')
  })

  it('stands the Accounts skeleton in the same two columns, the chart ghost on the right, ending on one line', () => {
    const block = wide()
    expect(block).toContain('.networth-page .page-skeleton > p + .card-grid { grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); align-items: stretch; }')
    expect(block).toContain('.networth-page .page-skeleton > p + .card-grid > :first-child { grid-column: 2; grid-row: 1; }')
    expect(block).toContain('.networth-page .page-skeleton > p + .card-grid > :last-child { grid-column: 1; grid-row: 1; }')
    // Both ghosts at the accounts card's wide height: the list's own cap plus the card's 158px of chrome
    // (718 at 1600×1000, measured round 3). The same cap expression as the list's, so the two cannot drift.
    const cap = 'clamp(420px, calc(100dvh - 440px), 720px)'
    expect(block).toContain(`.networth-accounts-tab .networth-accounts .table-scroll { max-height: ${cap}; }`)
    expect(block).toContain(`.networth-page .page-skeleton > p + .card-grid > * { min-height: calc(${cap} + 158px); }`)
  })

  it('leads the toolbar with the search, which takes the room the selects leave', () => {
    expect(css).toContain('.account-tools > .comparison-picker-bare { flex: 1 1 14rem; width: auto; }')
    expect(wide()).toContain('.networth-accounts-tab .account-tools > .comparison-picker-bare { flex: 1 1 0; min-width: 0; }')
  })

  it('parks the drill card under the sticky header when "View comparison ↑" reveals it', () => {
    expect(css).toContain('.networth-accounts-tab .chart-card { scroll-margin-top: calc(var(--sticky-inset, 0px) + .8rem); }')
  })

  // With nothing selected the card body is ChartCard's empty note (a direct child of the card), which
  // the fill rules do not grow: a stretched card left a 460px blank band at 1600×1000 (round 4).
  it('lets the empty note take a stretched card’s spare height, so the read-out stays at its foot', () => {
    expect(css).toContain('.networth-accounts-tab .chart-card-fill > .empty-note { flex: 1 0 auto; display: grid; place-items: center; }')
  })

  // refined.css' `:is(.refined-page, .dialog) .data-table th` is (0,2,1): a read-out rule must name
  // .data-table to win, or the change head stops wrapping and is clipped (browser pass, 2026-12-16).
  it('wraps the read-out head on rules that outrank refined.css, with figure columns sized to their figures', () => {
    expect(css).toContain('.networth-compare .data-table thead th { white-space: normal; line-height: 1.2; vertical-align: bottom; }')
    // Auto layout: the figure columns shrink to their content and the name takes the rest (measured
    // crushed to 89px at 1440×768 with fixed widths, round 3).
    expect(css).toContain('.networth-compare .data-table { margin-top: .35rem; table-layout: auto; width: 100%; }')
    expect(css).toContain('.networth-compare .data-table thead th:nth-child(n + 2) { width: 1%; }')
    expect(css).toContain('.networth-compare .data-table thead th:nth-child(2), .networth-compare .data-table thead th:nth-child(3) { white-space: nowrap; }')
    expect(css).toContain('.networth-compare .data-table thead th:nth-child(5) { width: 22px; }')
    expect(css).not.toMatch(/\.networth-compare [^{]*\{ width: (114|92)px; \}/)
    expect(css).not.toContain('.networth-compare .data-table { margin-top: .35rem; table-layout: fixed; }')
    // Only the body figures keep to one line; the head's .num cells wrap.
    expect(css).toContain('.networth-compare .data-table td.num { white-space: nowrap; }')
    // The low-specificity rules that lost are gone: no `.networth-compare th`, `.networth-compare .num`
    // or `.networth-compare :is(th, td)`.
    expect(css).not.toMatch(/\.networth-compare (th(?![a-z-])|\.num|:is\(th, td\))[^{,]*\{/)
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
