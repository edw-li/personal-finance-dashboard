import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { CARD_CHROME, CHART_CARD_ROWS, COMPARE_READOUT, COMPARE_READOUT_PARTS, FEED_SKELETON, OWNER_STRIP, READOUT_BLOCK, SCOPE_ROW, STAT_TILE, chartCardBox, ghostCardBody } from './skeletonMetrics'

const CSS = readFileSync(path.join(__dirname, 'panels.css'), 'utf8')
const SHELL = readFileSync(path.join(__dirname, 'shell', 'shell.css'), 'utf8')
// Comments out, whitespace flattened: a pin must survive a re-indent and a comment moving.
const flat = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')
describe('skeletonMetrics', () => {
  it('mirrors the CSS variables panels.css declares — a two-way pin, so neither can drift', () => {
    // The stylesheet owns the row heights; this module only names them. A number that moves in
    // one place and not the other is the layout shift coming straight back.
    expect(CSS).toContain(`--m-header-row: ${CHART_CARD_ROWS.header}px`)
    expect(CSS).toContain(`--m-header-controls: ${CHART_CARD_ROWS.headerControls}px`)
    expect(CSS).toContain(`--m-export-row: ${CHART_CARD_ROWS.exportRow}px`)
    // The zoom caption lies over the plot now (2026-12-15 calmer chart cards): no row, no twin.
    expect(CSS).not.toContain('--m-zoom-row')
    expect(CHART_CARD_ROWS).not.toHaveProperty('zoom')
    expect(CSS).toContain(`--m-caption-row: ${CHART_CARD_ROWS.caption}px`)
    // The tile has no CSS twin any more (2026-09-25 polish §4.6: ghosts stand in the real lines);
    // STAT_TILE is the measured one-delta tile at 1440, for card ghosts standing in for a tile row.
    expect(CSS).not.toContain('--m-stat-tile')
    expect(STAT_TILE).toBe(101)
    expect(CSS).toContain(`--m-owner-strip: ${OWNER_STRIP}px`)
    // A declared twin nobody READS reserves nothing: the header rows are min-heights on the real
    // header, which is what lets chartCardBox quote one number for every controls variant.
    expect(CSS).toContain('min-height: var(--m-header-row)')
    expect(CSS).toContain('min-height: var(--m-header-controls)')
    // --t-xfade is M2's token; until it lands the fallback in panels.css IS the twin of XFADE_MS,
    // and the timer that drops the veil must not outlive the animation that hides it.
    expect(CSS).toContain(`var(--t-xfade)`)
  })
  it('converts an outer box to a ghost BODY (never negative), sizes a chart card, derives each feed', () => {
    expect([ghostCardBody(491), ghostCardBody(20)]).toEqual([491 - CARD_CHROME, 0])
    // A real header is not the ghost's stand-in label: charging CARD_CHROME here under-counted a
    // card with controls by 21px and over-counted a bare one by 6.
    expect([chartCardBox(320), chartCardBox(360, { controls: true }), chartCardBox(280, { footer: true })]).toEqual([421, 476, 407])
    // A card whose legend is the readout row stands that row taller, whatever its plot's height.
    expect(READOUT_BLOCK).toBe(86)
    expect(chartCardBox(360, { controls: true, readout: true })).toBe(476 + 86)
    expect(chartCardBox(660, { controls: true, readout: true })).toBe(776 + 86)
    // Net worth's comparison read-out (2026-12-16 secondary tabs spec §2): the box measured with a
    // one-line column head, the second head line, and the box's own top margin outside it.
    expect(COMPARE_READOUT_PARTS).toEqual({ margin: 14.4, measuredBox: 118, secondHeadLine: 13.9 })
    expect(COMPARE_READOUT).toBe(146)
    // A card whose eyebrow sits in its tools row has no header row of its own (ChartCard inlineTools):
    // Net worth's Accounts drill card, 537 with its lede (25) and read-out, against 538 measured at 1280.
    expect(chartCardBox(280, { inlineTools: true })).toBe(40 + 12 + CHART_CARD_ROWS.exportRow + 280)
    expect(chartCardBox(280, { inlineTools: true }) + 25 + COMPARE_READOUT).toBe(537)
    // The page's call (LEDE_ROW is 25 there): the ghost BODY, which PageSkeleton draws inside its 60px of
    // card chrome, so the ghost card stands 537 — against the loaded card's 538 measured stacked at
    // 1280 in Edge (2026-12-17), one selected account.
    expect(ghostCardBody(chartCardBox(280, { inlineTools: true }) + 25 + COMPARE_READOUT)).toBe(537 - CARD_CHROME)
    // Controls set the header row whatever inlineTools says.
    expect(chartCardBox(360, { controls: true, inlineTools: true })).toBe(chartCardBox(360, { controls: true }))
    expect([FEED_SKELETON.paycheckBreakdown, FEED_SKELETON.paycheckProfiles, FEED_SKELETON.compVesting, FEED_SKELETON.compEvents, FEED_SKELETON.compGrants, FEED_SKELETON.esppLots, FEED_SKELETON.esppOfferings, FEED_SKELETON.taxesFiling]).toEqual([396, 333, 41, 285, 418, 790, 276, 750])
  })
  it('pins the scope row and its ghost to ONE height, and leaves `:empty` able to hide the row', () => {
    // The sticky row is 0px while ScopeBar has nothing to put in it and ~50px once the owner
    // chips land; on Paycheck, whose only scope control they are, that moved the whole body
    // down 66px (CLS 0.39, motion lane V). ONE rule, both selectors: the ghost cannot drift
    // from the bar it stands in for, because there is only one number to move.
    expect(flat(CSS)).toContain(
      `.scope-bar, .scope-bar-ghost { --m-scope-row: ${SCOPE_ROW}px; min-height: var(--m-scope-row); }`,
    )
    // The reservation belongs to the GHOST, not to the row: a blanket min-height would stand
    // 50px on every page that declares a scope row, including the ones with nothing coming.
    const row = flat(SHELL).match(/\.page-frame-scope \{[^}]*\}/)?.[0] ?? ''
    expect(row).toBeTruthy()
    expect(row).not.toContain('min-height')
    // The row is wrapped now (2026-09-13 polish §3: the sections strip shares the sticky block),
    // so `:empty` is tested on the row and the block hides when no child has anything in it.
    expect(flat(SHELL)).toContain('.page-frame-scope-row:empty { display: none; }')
    expect(flat(SHELL)).toContain('.page-frame-scope:not(:has(> :not(:empty))) { display: none; }')
    // The collapse is not an event: a household that turns out to be one person takes the
    // ghost away at once — a 50px row sliding shut is the same shift again, slower. (The
    // blocks inside still pulse; that is .skeleton's appearance, not the row's exit.)
    const ghostRules = flat(CSS).match(/\.scope-bar-ghost[^{]*\{[^}]*\}/g) ?? []
    expect(ghostRules.length).toBeGreaterThan(0)
    expect(ghostRules.join(' ')).not.toMatch(/transition|animation/)
  })
})
