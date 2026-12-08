// Every height a skeleton RESERVES, in one place (motion spec §7): a ghost standing in a different
// box than the block that replaces it IS the layout shift. Each number is the loaded layout's own
// arithmetic at a 16px root, from index.css (--density-card-pad) and panels.css — never a guess.
/** A .card's own frame, ghost or real: 17.6 top + 20 bottom padding + 2 border = 39.6. */
export const CARD_FRAME = 40
/** Ghost .card chrome: CARD_FRAME plus the stand-in label a ghost draws where a real card puts its
 *  header — 11 (.skeleton-label) + 9.6 margin. A REAL header is taller; chartCardBox charges that. */
export const CARD_CHROME = 60
/** One .drill-hint line (0.75rem × 1.5); one table row (0.85rem + 0.45rem padding, top and bottom);
 *  one .comp-form cell (11.5 label + 0.25rem gap + .field-input 6.4 + 6.4 + 2 + 17). */
export const HINT_LINE = 18
export const TABLE_ROW = 33
export const FORM_ROW = 51
/** The real .stat-tile with one delta line, measured at 1440 in Edge (2026-09-25 polish §4.6): 14.4 +
 *  1 border + 15.3 label + 7.2 + 23.8 figure + 5.6 + 17 delta + 16 + 1. Ghost TILES need no number —
 *  they stand in the real lines — so this is only for a CARD ghost standing in for a tile row. */
export const STAT_TILE = 101
/** The .networth-owner-strip BOX only — dt 15 + dd (2 margin + 24 line) = 41. Its 1rem margin is
 *  .skeleton-strip's `margin`, not part of this number: counting it twice stood the ghost 16px
 *  taller than the strip and pushed both charts down when the summary landed. */
export const OWNER_STRIP = 41
/** The scope row's INNER box — mirrored as --m-scope-row in panels.css, read by the real
 *  .scope-bar and by the ghost ScopeBar stands in the row while the household is still unknown.
 *  It is the Segmented control's own box: 1px border twice + 0.35rem padding twice + a 12.8px
 *  line box = 30.2 measured, rounded like every other twin here; the same number
 *  --m-header-controls reserves for the very same control inside a chart card. */
export const SCOPE_ROW = 30
/** Rows a ChartCard reserves whether or not the option landed — mirrored as --m-header-row /
 *  --m-header-controls / --m-export-row / --m-zoom-row / --m-caption-row in panels.css, which the
 *  test pins. The two header rows are min-heights on the REAL header, so a card with small controls
 *  and a card with none still agree with the box this module reports. */
export const CHART_CARD_ROWS = {
  header: 15, // .chart-card-header with only the eyebrow: its line box
  headerControls: 30, // …with a .segmented control row beside it
  exportRow: 34, // .chart-export's segmented row (30) + the 0.25rem that used to be its margin
  zoom: 21, // .chart-zoom-hint: 0.7rem × 1.5 + its 0.25rem top margin
  caption: 26, // one .drill-hint footer line + its 0.5rem margin
} as const
/** .chart-card-header's own 0.75rem bottom margin — outside the row it sits above. */
export const HEADER_MARGIN = 12
/** ms — mirrors `--t-xfade` (M2's token, written here as the fallback panels.css carries); only a
 *  timer can say when the fade ends and the veil goes. The test pins the two together. */
export const XFADE_MS = 180

/** SkeletonCard and PageSkeleton take the ghost BODY height; call sites think in the box the
 *  reader sees, and one place converts. */
export function ghostCardBody(outerHeight: number): number {
  return Math.max(0, outerHeight - CARD_CHROME)
}
/** A loaded ChartCard's outer box, so a ghost standing in for one can say so out loud. Every term
 *  is a row the card reserves in BOTH states, so the answer holds before the data lands:
 *  frame + header + export row + canvas + the optional zoom caption and footer line. */
export function chartCardBox(
  canvas: number,
  opts: { controls?: boolean; zoomable?: boolean; footer?: boolean } = {},
): number {
  return (
    CARD_FRAME +
    HEADER_MARGIN +
    (opts.controls === true ? CHART_CARD_ROWS.headerControls : CHART_CARD_ROWS.header) +
    CHART_CARD_ROWS.exportRow +
    canvas +
    (opts.zoomable === true ? CHART_CARD_ROWS.zoom : 0) +
    (opts.footer === true ? CHART_CARD_ROWS.caption : 0)
  )
}
/** Feed ghosts per call site (spec §7), each a BODY height — a block that is NOT a card (comp's bare
 *  tile row) takes the chrome SkeletonCard adds back off. */
export const FEED_SKELETON = {
  // The breakdown card, measured at 1440 in Edge (2026-09-25 polish review): its header's 7px over the ghost
  // label CARD_CHROME counts, a two-line hint (32) + 8, and the list — ten 30.2px lines and NET PAY's 46.8
  // (349). The tile row stands outside the feed now (§4.5), and the flow beside the list fills to its height
  // (PaycheckPage's FlowPanel), so this is the pair's box too. It was 3 × 18 + 12 × 33 — 54px tall.
  paycheckBreakdown: 7 + 32 + 8 + 349,
  // VestingTiles is a bare .kpi-row, not a card: the ghost card's own margin is the 1rem the row leaves
  // under its tiles, so the box is the tile alone (counting the 1rem as well stood the ghost 16px tall).
  compVesting: ghostCardBody(STAT_TILE),
  // The comp reviews card, measured at 1440 in Edge (2026-12-07, four reviews): 393.9 tall — the head row
  // (title + Record a comp review) 36, a four-line hint 64, the Columns row 26, the table (header + four
  // reviews) 202.8 and their gaps — less the chrome SkeletonCard adds. The next-steps strip under the
  // table is NOT counted: it loads by its own fetch once the reviews land, and may render nothing.
  // It was 5 × 18 + 2 × 51 + 5 × 33 (the old inline focal form), 23px taller than the card.
  compEvents: 334,
  // The RSU grants card on Manage, measured the same way with seven grants: 664 tall (the hint, the
  // two-row add form, Add grant, the table header + seven rows) less the chrome. It was a bare 280, so
  // the exceptions card under it jumped 324px when the schedule landed.
  compGrants: 604,
  // The ESPP lots card, measured at 1440 and 1280 in Edge (2026-12-07, six lots, two FMV findings):
  // 849.9 tall — the quote line and hint, the findings with their Use close buttons, the lot form
  // (its qualifying-date and purchase-price notes hang under level boxes), Add lot, the table header,
  // six lots and the Held row — less the chrome. It was 18 + 9 × 33 (315), so the offerings card
  // under it jumped 475px when the lots landed.
  esppLots: 790,
  // The offerings card, measured the same way with two offerings: 335.8 tall (the hint, the add form,
  // Add offering, the table header + two rows) less the chrome. It was 18 + 6 × 33 (216).
  esppOfferings: 276,
  // The Filing status card (2026-12-07 filing-status spec §12.6), derived rather than measured — no
  // real comparison existed to measure: the header's 7px over the ghost label CARD_CHROME counts; the
  // headline 46 (a 0.9rem line 21.6, its 0.4rem gap 6.4, the block's 0.2rem top 3.2 and 0.9rem bottom
  // 14.4); the tile row — a tile, its unit line 19 and the 1rem under the row; the table's 0.4rem top
  // and eleven rows (header, seven lines, Total, Difference, Deduction); the "Show each return" summary
  // 28 and its 0.75rem margin 12; the three standing notes (1rem margin, four hint lines, 0.5rem
  // between paragraphs × 3). A one-column unmarried year is shorter, and the ghost errs tall there.
  taxesFiling: 7 + 46 + (STAT_TILE + 19 + 16) + (6 + 11 * TABLE_ROW) + (28 + 12) + (16 + 4 * HINT_LINE + 3 * 8),
} as const
