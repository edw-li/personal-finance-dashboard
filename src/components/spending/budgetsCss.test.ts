import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Comments out, whitespace flattened (tableScrollCss.test.ts's idiom); the track ends are measured in
// Edge (2026-09-25 polish spec §3.7).
const CSS = readFileSync(path.join(__dirname, 'budgets.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')

describe('budget meters (budgets.css)', () => {
  // NWSP-14: each row sized its own figures column, so Housing's track ended at 1112 and the rest at 1119.
  it('gives every row one column template, the figures column as wide as the widest figure', () => {
    expect(CSS).toContain(
      '.budget-rows { display: grid; grid-template-columns: minmax(110px, 160px) minmax(0, 1fr) minmax(150px, max-content) auto; gap: 0.55rem 0.75rem; }',
    )
    expect(CSS).toContain('.budget-entry { grid-column: 1 / -1; display: grid; grid-template-columns: subgrid; row-gap: 0.35rem; }')
    expect(CSS).toContain('.budget-entry > * { grid-column: 1 / -1; }')
    expect(CSS).toMatch(/\.budget-row \{[^}]*display: grid;[^}]*grid-template-columns: subgrid;/)
  })

  // An empty track in --surface-2 was #1e222c on #171a21 — twelve of thirteen rows read as blank space.
  it('draws the empty track in --fill, so an empty meter reads as a meter', () => {
    expect(CSS).toMatch(/\.budget-meter \{[^}]*background: var\(--fill\);/)
  })
})

// 2026-12-16 secondary tabs §6.1: bullet meters. The card sets the marks' places as custom properties;
// what the browser draws from them is only here.
describe('bullet meters (budgets.css; secondary tabs §6.1)', () => {
  it('sizes the fill from the card’s place and tweens it on the enter token', () => {
    expect(CSS).toMatch(/\.budget-fill \{[^}]*width: var\(--meter-fill, 0%\);[^}]*transition: width var\(--t-enter\) var\(--ease-out\);/)
  })

  it('draws an over fill lighter red to the limit and solid red past it', () => {
    expect(CSS).toContain(
      '.budget-fill.is-over { background: linear-gradient(90deg, color-mix(in srgb, var(--negative) 38%, transparent) 0 var(--meter-cut, 0%), var(--negative) var(--meter-cut, 0%) 100%); }',
    )
  })

  it('marks the limit with a 2px tick in --text at its place on the scale', () => {
    expect(CSS).toMatch(/\.budget-limit-tick \{[^}]*position: absolute;[^}]*left: calc\(var\(--meter-limit\) - 1px\);[^}]*width: 2px;[^}]*background: var\(--text\);/)
  })

  it('draws the key’s swatches in the meters’ own inks, and lets the key wrap when narrow', () => {
    // A list, read item by item, drawn as the one row it was.
    expect(CSS).toMatch(/\.budget-key \{[^}]*display: flex;[^}]*flex-wrap: wrap;[^}]*padding: 0;[^}]*list-style: none;/)
    // Within the limit is the accent of a row under budget and the pale red of one past it: both inks.
    expect(CSS).toContain('.budget-key-within { background: linear-gradient(90deg, var(--accent) 0 50%, color-mix(in srgb, var(--negative) 38%, transparent) 50% 100%); }')
    expect(CSS).toContain('.budget-key-past { background: var(--negative); }')
    expect(CSS).toMatch(/\.budget-key-limit \{[^}]*width: 2px;[^}]*background: var\(--text\);/)
  })
})

// 2026-12-16 secondary tabs §6.2: the selection carries. jsdom draws none of this.
describe('the selection carries (budgets.css; secondary tabs §6.2)', () => {
  it('glides the marker on --t-glide only once it has been placed, behind the rows', () => {
    expect(CSS).toMatch(/\.budget-marker \{[^}]*position: absolute;[^}]*z-index: -1;[^}]*background: color-mix\(in srgb, var\(--accent\) 10%, transparent\);[^}]*box-shadow: inset 3px 0 var\(--accent\);/)
    expect(CSS).toContain('.budget-marker[data-placed] { transition: transform var(--t-glide) var(--ease-out), height var(--t-glide) var(--ease-out); }')
    expect(CSS).toMatch(/\.budget-rows\.has-marker \{[^}]*position: relative;[^}]*isolation: isolate;/)
    // Not --accent-wash: in dark it is --fill, the meter track's own ink, and the selected row's track vanished.
    expect(CSS).not.toMatch(/\.budget-marker \{[^}]*--accent-wash/)
  })

  it('steps the rows of both lists in from the marker’s edge by one measure, so they share a left edge', () => {
    expect(CSS).toContain('.budget-rows.has-marker .budget-row { padding-inline: .75rem .5rem; }')
    expect(CSS).toContain('.budget-workspace:has(.budget-rows.has-marker) ~ .budget-unbudgeted .budget-row { padding-inline: .75rem .5rem; }')
  })

  it('tweens the inspector’s month bars on the enter token', () => {
    expect(CSS).toMatch(/\.category-track i \{[^}]*transition: width var\(--t-enter\) var\(--ease-out\);/)
  })

  // meters.css's value-change glide (--t-roll, a more specific :is()) outranked the budget rules and set
  // both bars' pace; it no longer names them, so the --t-enter rules here own them in any load order.
  // The reduce block zeroes --t-enter, so under reduced motion both land at once.
  it('owns the budget fill’s and the inspector bars’ tween: meters.css’s glide no longer names them', () => {
    const meters = readFileSync(path.join(__dirname, '..', 'meters.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')
    const glide = /:is\(([^{]*)\) \{ transition: width var\(--t-roll\)/.exec(meters)
    expect(glide).not.toBeNull()
    expect(glide?.[1]).not.toContain('.budget-fill')
    expect(glide?.[1]).not.toContain('.category-track')
    // The old overflow tick is gone, and so is every rule that drew it.
    for (const sheet of ['../meters.css', '../../pages/SpendingPage.css']) expect(readFileSync(path.join(__dirname, sheet), 'utf8')).not.toContain('budget-overflow-tick')
  })

  it('cross-fades on the xfade token, only where motion is welcome', () => {
    expect(CSS).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{ \.is-crossfading \{ animation: category-crossfade var\(--t-xfade\) var\(--ease-out\); \} \}/)
    expect(CSS).toContain('@keyframes category-crossfade { from { opacity: 0; } }')
  })

  it('gives the rolling headline figure the box its two layers share', () => {
    expect(CSS).toContain('.category-history strong:has(> .figure-ink) { position: relative; }')
  })
})

describe('the budget editor in its dialog (budgets.css; 2026-12-09 dialog surfaces spec #13)', () => {
  // Its own box drew the editor's edge under its row. In the dialog the dialog is the frame, and a box
  // inside it would be a second one (dialog.css drops a form inset's the same way). Two classes, so it
  // outranks `.budget-editor` whatever order the sheets load in. No rule reached the editor's controls
  // through the row, the card or the page, so nothing else needs a new anchor.
  it('drops the editor’s own frame inside a dialog body', () => {
    expect(CSS).toContain('.dialog-body .budget-editor { margin: 0; padding: 0; border: 0; border-radius: 0; }')
  })

  // The dialog body's padding is the editor's edge (1rem under the head, as in every dialog). The form's own
  // 0.5rem block margins would add to it: above the first field always, and at the foot when no history
  // follows the form. Between the form and its history the 0.5rem stays, as under the row; the page's own
  // rule is main's layout and stays as it is.
  it('lets the dialog body’s padding be the editor’s edge, keeping the gap before the history', () => {
    expect(CSS).toContain('.dialog-body .budget-editor-form { margin-top: 0; }')
    expect(CSS).toContain('.dialog-body .budget-editor-form:last-child { margin-bottom: 0; }')
    expect(CSS).toContain('.budget-editor-form { display: flex; align-items: end; gap: 0.75rem; margin: 0.5rem 0; flex-wrap: wrap; }')
  })
})
