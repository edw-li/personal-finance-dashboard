// THE motion source of truth (2026-09-05 spec §1), in tokens.ts's shape: index.css carries
// the CSS copies for first paint and motion.test.ts fails on any drift; JS timers that must
// outlast a CSS animation read these numbers instead of re-typing them. fast = hovers,
// toggles, dims, overlay entrances; page = route content (was 180ms); enter = card
// entrance; stagger = per-card offset; xfade = skeleton → content (lane M3); nav =
// indicator slide; flash = pasted cell — the CSS animation AND the timer that clears it.
// glide = a dialog's height and position, stacked dialogs, list rows; beat = the success
// beat's hold before its exit (2026-12-09 dialog polish spec §0.1).
// roll = one digit of a figure travelling to its new value, and a meter gliding to a new
// length; tick = the gap between neighbouring digits; arrive = how long a data mark outside a
// chart (a tile's count-up, a meter's sweep) takes to arrive on a fresh page, which is the
// length of a chart's entrance (src/charts/entrance: one line draws for 600ms and its end
// label follows), so the figures, the bars and the chart beside them land together.
export const MOTION_MS = {
  fast: 120, page: 240, enter: 240, stagger: 40, xfade: 180, nav: 200, flash: 700, glide: 180, beat: 480,
  roll: 320, tick: 12, arrive: 640,
} as const

export const EASE_OUT = 'cubic-bezier(0.2, 0, 0, 1)'

/** Slow, fast, slow: the pace the chart entrances draw at (src/charts/entrance/distance.ts
 *  `ease`, a cubic ease-in-out), as a CSS curve for the marks that arrive beside them. */
export const EASE_IN_OUT = 'cubic-bezier(0.65, 0, 0.35, 1)'

/** The same pace for a value stepped by hand in JS (a tile's count-up). motion.test.ts holds
 *  it to the charts' own curve. */
export function easeInOut(t: number): number {
  if (t <= 0) return 0
  if (t >= 1) return 1
  return t < 0.5 ? 4 * t ** 3 : 1 - 4 * (1 - t) ** 3
}

/** Keep numbers legible as a card crosses the viewport edge. */
export const REVEAL = { floor: '0.92', range: '30%', rise: '2px' } as const

/** The viewport-edge scrims (spec §4b). The reveal dims one CARD as it nears an edge; the
 *  scrims say the same thing about the PAGE — a page-coloured fade at each edge of the content
 *  column, the top one arriving over the first `height` of scroll, the bottom one leaving over
 *  the last. `height` is one number in three places (the fade's height, the range it arrives
 *  over, the range it leaves over), so panels.css reads the token in all three rather than
 *  letting them drift. `alpha` multiplies the page-coloured END of the gradient only: it is a
 *  strength dial, never a geometry one, which is why it is a bare multiplier and not a colour.
 *  Strings, like REVEAL: these are CSS values, never arithmetic.
 *  32px at half strength since 2026-09-23 (spec §C11; shell F10, charts F8): at 120px and full
 *  strength the fades washed out the Overview's Year-to-date figures at rest, and at 1280×800
 *  the sticky row plus both scrims covered 44 % of the window. A hint, never a veil. */
export const SCRIM = { height: '32px', alpha: '0.5' } as const

/** Loading remains visibly dimmer than a card at the edge of the viewport. */
export const BUSY_DIM = '0.7' as const

/** Six groups, 0…5. Past that the cascade reads as lag, not choreography. */
export const STAGGER_CAP = 5

const DURATIONS = Object.keys(MOTION_MS) as (keyof typeof MOTION_MS)[]

/** The `:root` lines index.css must carry, character for character. */
export function cssMotionDeclarations(): string[] {
  return [
    ...DURATIONS.map((k) => `--t-${k}: ${MOTION_MS[k]}ms;`),
    `--ease-out: ${EASE_OUT};`,
    `--ease-in-out: ${EASE_IN_OUT};`,
    `--reveal-floor: ${REVEAL.floor};`,
    `--reveal-range: ${REVEAL.range};`,
    `--reveal-rise: ${REVEAL.rise};`,
    `--busy-dim: ${BUSY_DIM};`,
    `--scrim-h: ${SCRIM.height};`,
    `--scrim-alpha: ${SCRIM.alpha};`,
  ]
}

/** What `reduce` overrides. --ease-out is untouched: a curve over 0ms is still 0ms, and one
 *  name means no rule needs a reduced-motion twin. */
export function reducedMotionDeclarations(): string[] {
  return [...DURATIONS.map((k) => `--t-${k}: 0ms;`), '--reveal-floor: 1;', '--reveal-rise: 0px;']
}
