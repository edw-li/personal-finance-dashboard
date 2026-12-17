// Every height a skeleton RESERVES, in one place (motion spec §7): a ghost standing in a different
// box than the block that replaces it IS the layout shift. Each number is the loaded layout's own
// arithmetic at a 16px root, from index.css (--density-card-pad) and panels.css — never a guess.
/** A .card's own frame, ghost or real: 17.6 top + 20 bottom padding + 2 border = 39.6. */
export const CARD_FRAME = 40
/** Ghost .card chrome: CARD_FRAME plus the stand-in label a ghost draws where a real card puts its
 *  header — 11 (.skeleton-label) + 9.6 margin. A REAL header is taller; chartCardBox charges that. */
export const CARD_CHROME = 60
/** One .drill-hint line (0.75rem × 1.5); one table row (0.85rem + 0.45rem padding, top and bottom).
 *  (FORM_ROW, a .comp-form cell, went with that grid in the 2026-12-08 manage tabs redesign.) */
export const HINT_LINE = 18
export const TABLE_ROW = 33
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
 *  --m-header-controls / --m-export-row / --m-caption-row in panels.css, which the test pins. The two
 *  header rows are min-heights on the REAL header, so a card with small controls and a card with none
 *  still agree with the box this module reports. The zoom caption has no row: it lies over the plot
 *  (2026-12-15 calmer chart cards), so a zoomable card is no taller than any other. */
export const CHART_CARD_ROWS = {
  header: 15, // .chart-card-header with only the eyebrow: its line box
  headerControls: 30, // …with a .segmented control row beside it
  exportRow: 34, // .chart-export's segmented row (30) + the 0.25rem that used to be its margin; the 32px icon tools fit it
  caption: 26, // one .drill-hint footer line + its 0.5rem margin
} as const
/** .chart-card-header's own 0.75rem bottom margin — outside the row it sits above. */
export const HEADER_MARGIN = 12
/** A chart card's legend readout (ChartReadout: the row under the header that reads the column under
 *  the pointer), measured in Edge on production data (2026-12-16): its head line, two rows of series
 *  and its bottom margin. One row on a very wide card (64) and three or four on a narrow one (108,
 *  130): the rows follow the card's width and the series the data holds, neither of which a ghost
 *  knows, so it reserves the middle case. */
export const READOUT_BLOCK = 86
/** Net worth › Accounts' comparison read-out, the drill card's footer (2026-12-16 secondary tabs spec
 *  §2), at rest with the one account the page seeds, its top margin and rule included. Measured in
 *  Edge at 1600 (default density): the .networth-compare box was 118 with its column head on ONE line
 *  of the refined head type (0.825rem × 1.35 = 17.8); the head now wraps to two lines at 1.2 (2 × 15.84
 *  = 31.7), +13.9; and the box's own 0.9rem top margin, 14.4, sits outside that box. The parts are
 *  COMPARE_READOUT_PARTS, pinned by the test. Re-measured in Edge (2026-12-17): the drill card's ghost
 *  stands 537 against the loaded card's 538 stacked at 1280, and 718 against 718 wide at 1600×1000. */
export const COMPARE_READOUT_PARTS = { margin: 14.4, measuredBox: 118, secondHeadLine: 13.9 } as const
export const COMPARE_READOUT = Math.round(
  COMPARE_READOUT_PARTS.margin + COMPARE_READOUT_PARTS.measuredBox + COMPARE_READOUT_PARTS.secondHeadLine,
)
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
 *  frame + header + export row + canvas + the optional footer line; and, on a card whose legend is
 *  the readout row, that row at its usual two lines (READOUT_BLOCK). `inlineTools` (with no
 *  controls): the eyebrow sits IN the tools row (ChartCard `inlineTools`), so there is no header row of
 *  its own — counting both stood Net worth's Accounts ghost 14px over its card (measured 2026-12-16). */
export function chartCardBox(
  canvas: number,
  opts: { controls?: boolean; footer?: boolean; readout?: boolean; inlineTools?: boolean } = {},
): number {
  return (
    CARD_FRAME +
    HEADER_MARGIN +
    (opts.controls === true ? CHART_CARD_ROWS.headerControls : opts.inlineTools === true ? 0 : CHART_CARD_ROWS.header) +
    CHART_CARD_ROWS.exportRow +
    (opts.readout === true ? READOUT_BLOCK : 0) +
    canvas +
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
  // The Profile history card on Profiles, measured at 1440 in Edge on production data (2026-12-09,
  // five profiles, the manage tabs redesign): 392.7 tall — the head row, the two-sentence rules
  // line, the table (header + five rows) and the "+ New profile" slot, the form an inset that opens
  // on demand — less the 60.2 a SkeletonCard draws around its body (checked with the profiles GET
  // held open). It was a hand-written 240, whose ghost stood 300.2: 92.5 short here, and 689.7 short
  // of the card on main, where the form always stood open under the history.
  paycheckProfiles: 333,
  // VestingTiles is a bare .kpi-row, not a card: the ghost card's own margin is the 1rem the row leaves
  // under its tiles, so the box is the tile alone (counting the 1rem as well stood the ghost 16px tall).
  compVesting: ghostCardBody(STAT_TILE),
  // The comp reviews card, measured at 1440 in Edge on production data (2026-12-09, four reviews, the
  // manage tabs redesign): 345.4 tall — the head row (title + Record a comp review), the one-line rules,
  // the Columns row and the table (header + four reviews) — less the 60.2 a SkeletonCard draws around
  // its body (checked with the reviews GET held open: the ghost stands at 345.2). The next-steps strip
  // under the table is NOT counted: it loads by its own fetch once the reviews land, and may render
  // nothing. It was 334 over the four-line hint (2026-12-07), and 5 × 18 + 2 × 51 + 5 × 33 before that.
  compEvents: 285,
  // The RSU grants card on Manage, measured the same way with seven grants (2026-12-09): 478.2 tall —
  // the one-line rules, the table header + seven rows and the "+ New grant" slot, the form an inset
  // that opens on demand — less the chrome. It was 604 over the two-row add form, and a bare 280
  // before that, so the exceptions card under it jumped 324px when the schedule landed.
  compGrants: 418,
  // The ESPP lots card, measured at 1440 and 1280 in Edge (2026-12-07, six lots, two FMV findings):
  // 849.9 tall — the quote line and hint, the findings with their Use close buttons, the lot form
  // (its qualifying-date and purchase-price notes hang under level boxes), Add lot, the table header,
  // six lots and the Held row — less the chrome. It was 18 + 9 × 33 (315), so the offerings card
  // under it jumped 475px when the lots landed.
  esppLots: 790,
  // The offerings card, measured the same way with two offerings: 335.8 tall (the hint, the add form,
  // Add offering, the table header + two rows) less the chrome. It was 18 + 6 × 33 (216).
  esppOfferings: 276,
  // The Filing status card (2026-12-07 filing-status spec §12.6), measured at 1440 in Edge on a real
  // married year after its first-run setup — three comparable columns, the three standing notes and
  // one engine-warning line: 809.7 tall, less the chrome (the ghost of a 710 body measured 770.2, so
  // 60.2), and a 750 body's ghost stands 810.2. It was a term-by-term sum (710) worked out before any
  // real comparison existed, 39.5px short. An unmarried year's card lands about 220px shorter and a
  // married year missing its tables about 110px taller; the card is alone in its view, so either way
  // only the page's height moves, never anything above it.
  taxesFiling: 750,
} as const
