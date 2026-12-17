import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Comments out, whitespace flattened (tableScrollCss.test.ts's idiom); the constant card height is
// measured in Edge across the five breakdowns (2026-09-25 polish spec §3.6).
const CSS = readFileSync(path.join(__dirname, 'allocation.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')

describe('the Allocation aside beside the donut (allocation.css)', () => {
  // Exactly the plot's height while it sits beside the plot, so the card keeps one height across the
  // five breakdowns; the list box takes the squeeze — but never below a few rows (review): when the
  // aside's own lines grow (more caveats, the Missing quotes list open) the aside grows instead, and
  // nothing spills past the card.
  it('holds the aside at the plot height, the list flexing above a floor, the aside never below its content', () => {
    expect(CSS).toContain(
      '@container (min-width: 700px) { .chart-card-slot .allocation-aside { display: flex; flex-direction: column; height: var(--chart-h); min-height: min-content; } .chart-card-slot .allocation-aside > .allocation-table-scroll { flex: 1 1 0; min-height: 10rem; } }',
    )
  })

  it('puts the wider table before the ring at desktop widths without moving other charts', () => {
    expect(CSS).toContain('.chart-card-with-aside:has(.allocation-aside) { grid-template-columns: minmax(0, 1.42fr) minmax(0, 1fr); }')
    expect(CSS).toContain('.chart-card-aside:has(> .allocation-aside) { grid-area: 1 / 1; }')
    expect(CSS).toContain('.chart-card-with-aside:has(.allocation-aside) > .chart-card-plot { grid-area: 1 / 2; }')
  })

  // The floor makes Missing quotes' own release redundant: an open list grows the aside by itself.
  it('needs no special release for the Missing quotes list', () => {
    expect(CSS).not.toContain('allocation-missing-quotes[open]')
  })
})

describe('the targets form in its dialog (allocation.css, dialog surfaces spec #14)', () => {
  // The dialog is the frame: the form's own panel would draw a second box inside it, and its padding would
  // keep the sticky foot (.dialog-foot) from reaching the body's edges.
  it('drops the form’s own panel inside the dialog body', () => {
    expect(CSS).toContain('.dialog-body .allocation-target-form { margin: 0; padding: 0; border: 0; border-radius: 0; background: none; }')
    // Inline (no dialog layer) it keeps its panel.
    expect(CSS).toContain('.allocation-target-form { background: var(--surface-2); border: 1px solid var(--border); border-radius: 8px; padding: 14px; margin: 12px 0; }')
  })
})

// 2026-12-16 secondary tabs spec §4: reading first, upkeep on demand. jsdom has no layout, so the look the
// mock approved is pinned as text.
describe('upkeep on demand (allocation.css, secondary tabs spec §4)', () => {
  it('draws the unclassified note as an advisory row on the amber rule, not a card', () => {
    expect(CSS).toContain('.allocation-review { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; padding: .5rem .6rem .5rem .75rem; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); font-size: .835rem; }')
    expect(CSS).toContain(".allocation-review::before { content: ''; align-self: stretch; width: 3px; margin-block: .15rem; border-radius: 2px; background: var(--warn); }")
    expect(CSS).toContain('.allocation-review .button { margin-left: auto; }')
    // It no longer shares the chart footer's rule.
    expect(CSS).not.toContain('.allocation-footer, .allocation-review')
  })

  it('rests an upkeep card as one row: title and state on a wrapping lead, the door at the end', () => {
    expect(CSS).toContain('.allocation-upkeep.card { padding-block: .8rem; }')
    expect(CSS).toContain('.allocation-upkeep .card-title-row { margin-bottom: 0; gap: 1rem; flex-wrap: wrap; }')
    expect(CSS).toContain('.allocation-upkeep .allocation-upkeep-lead { display: flex; align-items: baseline; gap: .4rem 1.1rem; flex-wrap: wrap; min-width: 0; flex: 1; }')
    expect(CSS).toContain('.allocation-upkeep .allocation-upkeep-state { margin: 0; padding: 0; text-align: left; font-size: .85rem; color: var(--muted); }')
    expect(CSS).toContain('.allocation-upkeep .allocation-upkeep-state b { color: var(--text); }')
  })

  it('turns the toggle’s chevron on a token the reduced-motion block zeroes, and hides the body by its attribute', () => {
    expect(CSS).toContain('.allocation-upkeep-toggle svg { width: 15px; height: 15px; transition: transform var(--t-fast) var(--ease-out); }')
    expect(CSS).toContain(".allocation-upkeep-toggle[aria-expanded='true'] svg { transform: rotate(180deg); }")
    expect(CSS).toContain('.allocation-upkeep-body { padding-top: .9rem; margin-top: .8rem; border-top: 1px solid var(--rule, var(--border)); }')
    expect(CSS).toContain('.allocation-upkeep-body[hidden] { display: none; }')
  })
})
