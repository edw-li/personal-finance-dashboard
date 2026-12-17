import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Comments out, whitespace flattened (tableScrollCss.test.ts's idiom); the packed columns are measured
// in Edge (2026-09-25 polish spec §3.5).
const CSS = readFileSync(path.join(__dirname, 'taxes.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')

describe('Tax tables: the shared form grammar draws the frame (taxes.css)', () => {
  // The sections, stacks, cards, rules line, status bar, sub-card, inset panel and add slot moved to
  // panels.css (2026-12-08 input pages redesign spec §1; formGrammar.test.ts pins them there). The
  // markup carries both classes, and this sheet keeps only the page's own declarations.
  it('no longer draws what the form grammar draws', () => {
    for (const moved of [
      '.bracket-section {',
      '.bracket-section-title',
      '.bracket-columns',
      '.bracket-column {',
      '.bracket-group {',
      '.bracket-card-title',
      '.bracket-card-note',
      '.bracket-person-head',
      '.bracket-person-add',
      '.bracket-rules',
      '.bracket-status-row',
      '.bracket-status-head',
      '.bracket-status-label',
      '.segmented.bracket-status-tabs {',
      '.segmented.bracket-status-tabs button {',
      '.segmented.bracket-status-tabs button:not(.active):hover',
      '.segmented.bracket-status-tabs button.active',
      '.status-figures {',
      '.status-figures-head',
      '.status-figures-title',
      '.status-figures-for',
    ]) {
      expect(CSS, moved).not.toContain(moved)
    }
    // What stays the page's own: the person slot's grid, and a person's table stretching across it.
    expect(CSS).toContain('.bracket-person { display: grid; justify-items: start; gap: 0.35rem; }')
    expect(CSS).toContain('form.bracket-person { justify-items: stretch; }')
  })

  it('retires the row grid', () => {
    expect(CSS).not.toContain('.bracket-grid')
  })
})

// jsdom computes no :focus-visible and no outline (focusCss.test.ts's note): the Filing status
// tables' focus stop and row headers are pinned here.
describe('the Filing status tables (taxes.css)', () => {
  it('rings a focused scroll box inset, in the accent, so a clipping Disclosure cannot cut it', () => {
    expect(CSS).toContain('.filing-table-scroll:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }')
  })

  it('reads the row headers as body text, and keeps the Total row’s label as bold as its figures', () => {
    expect(CSS).toContain(
      '.filing-table tbody th { font-size: inherit; font-weight: inherit; letter-spacing: normal; text-transform: none; color: inherit; }',
    )
    expect(CSS).toContain('.filing-table .filing-total-row :is(th, td) { font-weight: 600; }')
  })
})

// The Tax tables redesign (2026-12-08 spec §2): what jsdom cannot compute — a focus-only reveal, the
// boxes' widths and a tab's mark — is pinned here.
describe('the Tax tables cards (taxes.css)', () => {
  it('shows a threshold’s money echo only while its box has focus, floated over the row below', () => {
    expect(CSS).toMatch(/\.bracket-table \.bracket-echo \{ display: none; position: absolute; z-index: 2; top: calc\(100% - 0\.35rem\);/)
    expect(CSS).toContain('.bracket-threshold-cell { position: relative; }')
    expect(CSS).toContain('.bracket-threshold-cell:focus-within > .bracket-echo:not(:empty) { display: block; }')
  })

  // Measured in Edge: "$10,000,000.00" scrolls no wider than the threshold box's 132px of text at the
  // comfortable density, nor its 119px at compact, so neither clips; "37.005%" fits the rate box's 76.
  it('sizes the threshold box for $10,000,000.00 and the rate box for 37.005%', () => {
    expect(CSS).toContain('.bracket-threshold-cell .field-input { width: 9.5rem; }')
    expect(CSS).toContain('.bracket-rate-cell .field-input { width: 6rem; }')
  })

  it('fits the editable columns to each narrow form and reserves room for the remove action', () => {
    expect(CSS).toContain('.bracket-group form { container: brackets / inline-size; }')
    expect(CSS).toContain('@container brackets (width < 23rem) { .bracket-table { table-layout: fixed; }')
    expect(CSS).toContain('.bracket-table th:last-child { width: 2.25rem; }')
    expect(CSS).toContain('.bracket-table .field-input { width: 100%;')
    expect(CSS).toContain('.bracket-table .field-input:not(:focus) { font-size: clamp(.75rem, 4.5cqi, .85rem); }')
  })

  it('keeps the shared raised card surfaces and stack spacing for both Inputs and Tax tables', () => {
    expect(CSS).not.toContain('.form-column > .form-card')
    expect(CSS).not.toContain('.form-card + .form-card')
    expect(CSS).not.toContain('.form-column + .form-column')
  })

  // The shell supplies the highlight and keyboard focus ring.
  it('keeps the tab’s mark its own, and the tabs addressed only through .segmented', () => {
    expect(CSS).not.toContain('.segmented-indicator')
    expect(CSS).not.toMatch(/(^|[^.\w-])\.bracket-status-tabs/)
    expect(CSS).toContain('.segmented.bracket-status-tabs button:not(.active) .bracket-tab-mark { color: var(--accent); }')
  })
})

// The recommended filing status in green (2026-12-08 spec §1): the tile, both pills and the column.
describe('the recommended filing status (taxes.css)', () => {
  it('borders and washes the recommended tile in the house green, and fills its pill', () => {
    expect(CSS).toContain(
      '.filing-recommended > .stat-tile { border-color: var(--positive); background: color-mix(in srgb, var(--positive) 7%, var(--surface)); }',
    )
    expect(CSS).toContain(
      '.filing-recommended .stat-badge { max-width: none; background: var(--positive); color: var(--on-accent); font-weight: 600; }',
    )
  })

  it('fills the header’s badge the same way, and washes the column with its Total in green', () => {
    expect(CSS).toMatch(/\.badge\.badge-recommended \{[^}]*border-color: var\(--positive\); background: var\(--positive\); color: var\(--on-accent\);/)
    expect(CSS).toContain('.filing-table .is-recommended { background: color-mix(in srgb, var(--positive) 7%, transparent); }')
    expect(CSS).toContain('.filing-table .filing-total-row td.is-recommended { color: var(--positive); }')
  })
})

// New tax year… opens a dialog (2026-12-09 dialog surfaces spec §4 #16). Its content is portaled to
// <body>, out of the title row, so a rule that reached it through the menu's wrapper in the page is
// anchored on the dialog's own content instead; the popover's anchoring and placement go.
describe('New tax year… as a dialog (taxes.css)', () => {
  it('anchors the create banner’s gap on the dialog’s content, not on the menu in the title row', () => {
    expect(CSS).toContain('.tax-year-dialog .error-banner { margin-top: 0.6rem; }')
    expect(CSS).not.toContain('.tax-year-menu .error-banner')
  })

  it('drops the popover’s anchor and placement', () => {
    expect(CSS).not.toContain('.tax-year-menu .popover-surface')
    expect(CSS).not.toMatch(/\.tax-year-menu \{/)
  })
})

// The filing status's Change… opens a dialog (2026-12-09 dialog surfaces spec §4 #17), out of the
// sticky scope row: the loading line's and the banner's gaps hang on the dialog's own content, and
// the legend keeps the zero margin the scope row's eyebrow resets gave it (shell.css, two classes,
// which outranked this sheet's 0.4rem — so the legend never had that gap).
describe('the filing status as a dialog (taxes.css)', () => {
  it('anchors the loading line’s and the banner’s gaps on the dialog’s content', () => {
    expect(CSS).toContain('.filing-status-dialog .drill-hint { margin: 0.6rem 0 0; }')
    expect(CSS).toContain('.filing-status-dialog .error-banner { margin-top: 0.6rem; }')
  })

  it('keeps the legend flush, as it sat under the scope row’s eyebrow resets', () => {
    expect(CSS).toContain('.filing-status-options legend { margin: 0; padding: 0; }')
  })

  it('drops the popover’s anchor and placement', () => {
    expect(CSS).not.toContain('.filing-status-popover')
    expect(CSS).not.toMatch(/\.filing-status-menu \{/)
  })
})

// Taxes → Inputs as cards (2026-12-08 input pages redesign spec §2.3): one track template per card
// — the label, then a 120px box track (two on a married year) — so the boxes line up down a stack;
// the chip on a line of its own; the total at the foot under a divider, in the text's own ink.
describe('the Taxes → Inputs cards (taxes.css)', () => {
  it('aligns each label and box and highlights the row on focus and hover', () => {
    expect(CSS).toContain('.tax-input-row { display: grid; grid-template-columns: minmax(0, 1fr) 120px; align-items: center; gap: 0.1rem 0.5rem; }')
    expect(CSS).toContain('.tax-input-label label, .tax-input-label .tax-input-name { font-size: 0.82rem; overflow-wrap: anywhere; }')
    expect(CSS).toContain('.tax-input-row:focus-within, .tax-input-row:hover { background: var(--fill); border-radius: 4px; }')
    expect(CSS).toContain(
      '.tax-input-note { grid-column: 1; grid-row: 2; min-width: 0; color: var(--muted); font-size: 0.72rem; line-height: 1.35; }',
    )
  })

  it('gives a married year’s cards two box tracks, a household line spanning both', () => {
    expect(CSS).toContain(
      '.tax-card.is-split .tax-card-head, .tax-card.is-split .tax-input-row { grid-template-columns: minmax(0, 1fr) 120px 120px; }',
    )
    expect(CSS).toContain(
      '.tax-card.is-split .field-input.tax-input-wide, .tax-card.is-split .tax-computed.tax-input-wide, .tax-card.is-split .tax-input-household { grid-column: span 2; }',
    )
  })

  it('puts a chip on its own line, and the total at the foot under a divider', () => {
    expect(CSS).toContain('.tax-card .tax-suggestion { grid-column: 1 / -1; justify-self: start; }')
    expect(CSS).toContain('.tax-card .tax-total-row { margin-top: 0.1rem; padding-top: 0.45rem; border-top: 1px solid var(--border); }')
    expect(CSS).toContain('.tax-total-row .tax-input-name, .tax-total-row .tax-computed { color: var(--text); font-weight: 600; }')
  })

  it('retires the flat grid’s reserved chip track and its person header row', () => {
    // The track itself — the last column of every row's template (`minmax(0, 1fr) 120px 170px`, a
    // married year's `minmax(0, 40ch) 120px 120px 170px`) — not any 170px the sheet may use elsewhere.
    expect(CSS).not.toMatch(/grid-template-columns: [^;]*120px 170px/)
    expect(CSS).not.toContain('.tax-input-head')
    expect(CSS).not.toContain('.tax-input-grid.is-split')
  })
})

// "Will I owe?": answer, why, what to do (2026-12-16 secondary tabs spec §1). jsdom has no layout
// and no container queries, so the geometry the mock fixed is pinned here as text.
describe('the Will I owe? card (taxes.css)', () => {
  it('sets the answer beside its action, in one column without one or under a 760px container', () => {
    expect(CSS).toContain('.wio-answer { display: grid; grid-template-columns: minmax(0, 1fr);')
    expect(CSS).toContain('.wio-answer:has(> .wio-act) { grid-template-columns: minmax(0, 1fr) 372px; }')
    expect(CSS).toContain('@container page (width < 760px) { .wio-answer:has(> .wio-act) { grid-template-columns: minmax(0, 1fr); } }')
  })

  it('draws the track’s segments in tokens: solid and dim accent, the outlined gap, the green past the tax', () => {
    expect(CSS).toContain('.wio-seg.is-sofar { background: var(--accent); }')
    expect(CSS).toContain('.wio-seg.is-tocome { background: var(--accent); opacity: .45; }')
    expect(CSS).toContain('.wio-seg.is-gap { background: color-mix(in srgb, var(--negative) 20%, transparent); outline: 1px solid var(--negative); outline-offset: -1px; }')
    expect(CSS).toContain('.wio-seg.is-over-sofar { background: var(--positive); }')
    expect(CSS).toContain('.wio-seg.is-over-tocome { background: var(--positive); opacity: .45; }')
  })

  it('places ticks and the harbor label on the track’s own scale, the label left of the tick unless it is near the start', () => {
    expect(CSS).toMatch(/\.wio-tick \{[^}]*left: var\(--at\);/)
    expect(CSS).toContain('.wio-tick-label .is-met { color: var(--positive); }')
    expect(CSS).toContain('.wio-tick-label .is-unmet { color: var(--warn); }')
  })

  // Review I3: beside the 372px action card the verdict column is narrow at page widths the page
  // container cannot tell apart; the label wraps within its side of the tick, in flow above the bar.
  it('lets the harbor label wrap within its side of the tick, in flow above the bar', () => {
    expect(CSS).toContain('.wio-tick-label { display: block; box-sizing: border-box; width: fit-content; margin-bottom: 8px; white-space: normal;')
    expect(CSS).not.toMatch(/\.wio-tick-label \{[^}]*position: absolute/)
    expect(CSS).toContain('.wio-tick-label.is-left { max-width: var(--at); margin-left: auto; margin-right: calc(100% - var(--at)); padding-right: 7px; text-align: right; }')
    expect(CSS).toContain('.wio-tick-label.is-right { max-width: calc(100% - var(--at)); margin-left: var(--at); padding-left: 7px; }')
    expect(CSS).toContain('.wio-barline { position: relative; }')
  })

  // Browser pass on live data: at a 1024px page the card was 735px wide but the verdict block, the
  // action card and the bar were 824px, and at 390 they were 824px against a 351px card. The
  // reconciliation table's min-content width climbed through .wio, a grid with no column template,
  // whose grid items keep min-width: auto. Every level down to .recon-scroll must be able to shrink,
  // so the table scrolls inside its section instead of pushing the card sideways.
  it('lets every level of the card shrink, so the reconciliation table scrolls inside its section', () => {
    expect(CSS).toContain('.wio { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.1rem; margin-top: .35rem; }')
    expect(CSS).toContain('.wio > * { min-width: 0; }')
    expect(CSS).toContain('.wio-answer > * { min-width: 0; }')
    expect(CSS).toContain('.wio-recon { min-width: 0;')
    expect(CSS).toContain('.recon-scroll { position: relative; overflow-x: auto; }')
  })

  // Browser re-measure: the action column's visually hidden header name is position: absolute; with a
  // static .recon-scroll its containing block lay outside the scroll box, so it was not clipped and
  // widened the page (11px of sideways scroll at 1024, 408px at 390).
  it('contains and clips what is absolutely positioned inside the scrolled table', () => {
    expect(CSS).toContain('.recon-scroll { position: relative; overflow-x: auto; }')
  })

  it('keeps the head’s matched figure whole on one line, its label free to wrap', () => {
    expect(CSS).toMatch(/\.wio-matched b \{[^}]*white-space: nowrap;/)
  })

  it('stacks the split’s legs on the verdict column’s own width, not the page’s', () => {
    expect(CSS).toContain('.wio-verdict-block { min-width: 0; container: wio-verdict / inline-size; }')
    expect(CSS).toContain('@container wio-verdict (width < 620px) { .wio-legs { grid-template-columns: minmax(0, 1fr); } }')
    expect(CSS).not.toContain('@container wio-verdict (width < 520px)')
    expect(CSS).not.toMatch(/@container page \(width < 560px\) \{ \.wio-legs/)
  })

  // Side by side, the legs share five rows (title, verdict, harbor label, bar, legend) so both bars
  // sit at one height even when only one leg has a harbor label or its label wraps further.
  it('lines the side-by-side legs’ bars up on shared rows, where subgrid is supported', () => {
    expect(CSS).toContain(
      '@supports (grid-template-rows: subgrid) { @container wio-verdict (width >= 620px) { ' +
        '.wio-legs { grid-template-rows: repeat(5, auto); row-gap: 0; } ' +
        '.wio-leg { display: grid; grid-row: span 5; grid-template-rows: subgrid; } ' +
        '.wio-leg > .wio-track { display: grid; grid-row: 3 / span 3; grid-template-rows: subgrid; } ' +
        '.wio-leg .wio-tick-label { grid-row: 1; align-self: end; } ' +
        '.wio-leg .wio-barline { grid-row: 2; } ' +
        '.wio-leg .wio-legend { grid-row: 3; align-self: start; } } }',
    )
  })

  // The refined theme's `:is(.refined-page, .dialog) .data-table th` (0,2,1) out-ranked a plain
  // `.recon-person th` (0,1,1), so the person header lost its eyebrow face in the browser.
  it('sets the person header as a small uppercase eyebrow that out-ranks the refined table header', () => {
    expect(CSS).toContain('.recon-table tr.recon-person th { padding-top: 10px; text-align: left; font-size: .7rem; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: var(--muted); }')
    expect(CSS).toContain('.recon-table tr.recon-person .recon-person-detail { margin-left: .6rem; font-weight: 400; letter-spacing: 0; text-transform: none; }')
    expect(CSS).not.toMatch(/(^|\} )\.recon-person th \{/)
  })

  it('draws the tax effect as a diverging bar, half a cell each way from the axis', () => {
    expect(CSS).toContain('.wio-div > span { position: absolute; top: 0; height: 100%; width: calc(var(--w) / 2); }')
    expect(CSS).toContain('.wio-div > .is-down { right: 50%; background: var(--positive);')
    expect(CSS).toContain('.wio-div > .is-up { left: 50%; background: var(--negative);')
  })

  it('makes a row the door to Inputs: a pointer, and a wash on hover or keyboard focus', () => {
    expect(CSS).toContain('.recon-table tr.is-door { cursor: pointer; }')
    expect(CSS).toContain('.recon-table tr.is-door:is(:hover, :focus-within) > td { background: color-mix(in srgb, var(--accent) 9%, transparent); }')
    expect(CSS).toContain('.recon-table tr.is-flagged > td:first-child { box-shadow: inset 3px 0 0 var(--warn); }')
    expect(CSS).toContain('.recon-table tr.is-quiet > td { color: var(--muted); }')
  })

  it('gives the side findings one register: an accent rule, amber for a warning', () => {
    expect(CSS).toContain('.wio-notes li::before { content: \'\'; align-self: stretch; border-radius: 2px; background: var(--accent); }')
    expect(CSS).toContain('.wio-notes li.is-warn::before { background: var(--warn); }')
  })

  it('retires the tiles’ partner block, the side-ruled sentences, the old strip and its chip', () => {
    for (const gone of [
      '.withholding-partner',
      '.withholding-trap',
      '.withholding-remedy',
      '.withholding-cta',
      '.withholding-start',
      '.recon-strip',
      '.recon-matched',
      '.recon-flag',
      '.recon-actions .chip + .chip',
      '.withholding-panel .hint .chip',
    ]) {
      expect(CSS).not.toContain(gone)
    }
  })
})
