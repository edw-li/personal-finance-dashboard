import { useEffect, useLayoutEffect, useRef } from 'react'
import { echarts, registerThemeVersion } from '../charts/echarts'
import type { EChartsOption } from '../charts/echarts'
import { easeBlur } from '../charts/blur'
import { dissolve, endDissolve, holdPicture } from '../charts/dissolve'
import { canStage, entranceRunning, finishEntrance, layoutOption, settleStillLines, startEntrance, suspendEntrance } from '../charts/entrance'
import { fitMonthAxes, hasMonthAxes, monthAxesKey, monthAxesPatch } from '../charts/monthLabels'
import { defaultCursor, hasSankey, pinSeriesMotion, quiesceRipples, unclipSankeyEntrance } from '../charts/motion'
import { lightFromDark, recolorOption } from '../charts/recolor'
import type { ZoomWindow } from '../charts/timeZoom'
import { useChartDecals } from './useChartDecals'
import { useReducedMotion } from './useReducedMotion'
import { useTheme } from './shell/ThemeProvider'

export type EChartsInstance = ReturnType<typeof echarts.init>

// The subset of echarts event params the pages consume; the runtime object carries more.
export interface EChartEventParams {
  seriesName?: string
  seriesType?: string
  name?: string
  dataIndex?: number
  seriesIndex?: number
  dataType?: string
  event?: { offsetX?: number }
  value?: unknown
  /** The colour echarts drew the element in, and its border's: a plain colour, a gradient or pattern object, or
   *  nothing. Read only for the explain dialog's title dot (2026-12-09 dialog polish spec §8.1; charts/selection.ts
   *  colorOf), never computed with. */
  color?: unknown
  borderColor?: unknown
}

// An x-axis's label SET that follows the window it shows — the portfolio's weekly axis picks its
// month stride from the range on screen (2026-09-23 spec §C4, review round 1) and carries the
// labelled categories as `axisLabel.customValues`. It rides the zoom fast path below: left out of
// the fingerprint, and merged onto the live instance when it changes, so a range chip still
// morphs instead of snapping just because its window labels months where All labelled quarters.
type LabelledAxis = { axisLabel?: { customValues?: unknown } & Record<string, unknown> } & Record<string, unknown>

function xAxesOf(option: EChartsOption): LabelledAxis[] {
  const axis = (option as { xAxis?: LabelledAxis | LabelledAxis[] }).xAxis
  return axis === undefined ? [] : Array.isArray(axis) ? axis : [axis]
}

function withoutLabelSets(option: EChartsOption): EChartsOption {
  const axes = xAxesOf(option)
  if (!axes.some((axis) => axis.axisLabel?.customValues !== undefined)) return option
  const stripped = axes.map((axis) =>
    axis.axisLabel?.customValues === undefined
      ? axis
      : { ...axis, axisLabel: { ...axis.axisLabel, customValues: undefined } },
  )
  const xAxis = (option as { xAxis?: unknown }).xAxis
  return { ...option, xAxis: Array.isArray(xAxis) ? stripped : stripped[0] } as EChartsOption
}

export default function EChart({
  option,
  height = 320,
  ariaLabel,
  onClick,
  onHover,
  onHoverEnd,
  instanceRef,
  onLegendChange,
  onAxisHover,
  onDataZoom,
  onWidth,
  animateEntrance = true,
  independentLines = false,
  view,
  zoomWindow,
  group,
}: {
  option: EChartsOption
  /** Pixels, or 'fill' = `height: 100%` for a host whose parent sizes it (the expanded chart
   *  dialog's flex column — 2026-09-13 spec §2.3). The ResizeObserver below refits either way. */
  height?: number | 'fill'
  // A one-sentence description of what the chart SHOWS (deliberate house wording — ECharts'
  // generated aria is switched off in the decal merge below). REQUIRED since the chart
  // grammar (2026-09-04, spec §14): ChartCard forwards its own required prop, so a nameless
  // mount is a compile error, not a review note.
  ariaLabel: string
  onClick?: (params: EChartEventParams) => void
  onHover?: (params: EChartEventParams) => void
  onHoverEnd?: () => void
  // Escape hatch for cross-chart coordination (dispatchAction from a sibling chart's
  // handlers). Must be a STABLE ref (useRef) — a fresh object every render would
  // re-init the chart via the effect dep below.
  instanceRef?: { current: EChartsInstance | null }
  /** Mirrors legend toggles into page state (2026-08-25 spec §2e) with echarts' full
   *  name→shown map, COPIED — fed back via legend.selected so notMerge rebuilds keep
   *  the picks. */
  onLegendChange?: (selected: Record<string, boolean>) => void
  /** The x-axis category under the engine's axis pointer, as it moves (a pointer, a connected
   *  sibling, a showTip); null when it leaves. Read from the engine's own updateAxisPointer event
   *  and held in a ref like the other handlers: it never repaints the chart. ChartCard's readout. */
  onAxisHover?: (column: number | null) => void
  /** Mirrors a ctrl+wheel/drag-pan window into page state, as category-axis indices. */
  onDataZoom?: (window: { startValue: number; endValue: number }) => void
  /** The container's measured width, on mount (before the first paint) and every resize — for an
   *  option whose labels depend on it (the portfolio's weekly axis, code review 5). Pages
   *  quantize it. */
  onWidth?: (width: number) => void
  /** false = paint the option already-drawn (cached revisits must not replay the
   *  entrance dance — 2026-08-27 spec §1). Default true. Merged after the page's
   *  option, exactly like the reduced-motion force. */
  animateEntrance?: boolean
  /** Separate histories can have their own clock. Comparisons share the date at the tip. */
  independentLines?: boolean
  /** Which of its alternative pictures the option draws: the value of a chart-local mode control
   *  (by group / by owner / share %). A repaint that arrives with a different view dissolves from
   *  the old picture to the new (charts/dissolve.ts) instead of cutting; what the two share holds
   *  still. It is compared with the view of the LAST PAINT, so a view whose data arrives later
   *  dissolves when its picture does, not when the control was pressed. Leave it unset where the
   *  engine already morphs the change (same series, new data): two motions on one change is one
   *  too many. Scope changes are not views. */
  view?: string
  /** The resolved target window for the option's dataZoom (timeZoom's resolvedWindow).
   *  When set, an option change that differs ONLY in its dataZoom is applied as an
   *  animated dataZoom ACTION on the live instance instead of a notMerge rebuild —
   *  the range chips morph instead of snapping (spec Addendum §A2). Pass a
   *  useMemo'd value: the fingerprint compare below runs per effect firing.
   *  CONTRACT: the fingerprint is JSON — it carries the option, the resolved theme,
   *  `__decals` and `__reduced`, and function-valued props (tooltip/axisLabel formatters,
   *  grammar.ts's `stagger` delay) are invisible to it. A formatter closure may only
   *  capture state that ALSO surfaces in serializable option parts (series names/ids/data),
   *  or a formatter-only change would ride the fast path and never reach the chart. All
   *  six wired options hold this today (verified 2026-08-27). */
  zoomWindow?: ZoomWindow
  /** echarts.connect group (chart spec §8): same-axis siblings share axisPointer and zoom.
   *  Applied in its OWN effect (keyed on the theme deps, so a palette re-init re-connects):
   *  a page that toggles the group on drill keeps its instance instead of losing the canvas
   *  the bar → pie morph runs on (spec §6). */
  group?: string
}) {
  const { resolved, version: themeVersion } = useTheme()
  // Live (spec §11): a change of the OS preference while mounted re-runs the option effect
  // below and re-applies `animation: false` — the module-scope read it replaces froze the
  // answer at first import.
  const reducedMotion = useReducedMotion()
  // Appearance › Chart patterns (spec §14).
  const decals = useChartDecals()
  const containerRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<EChartsInstance | null>(null)
  // Fingerprint of the last APPLIED option minus its dataZoom (the zoom fast path's
  // "nothing else changed" proof). Reset whenever the chart itself is rebuilt — a fresh
  // instance has no applied option to be equal to.
  const lastStrippedRef = useRef<string | null>(null)
  // The x-axis label sets last put on the chart (JSON), so the fast path merges only a change.
  const lastLabelSetsRef = useRef<string | null>(null)
  // Has this MOUNT ever painted? Unlike lastStrippedRef this survives the init effect, so a
  // palette re-init repaints already-drawn instead of replaying the entrance (spec §6).
  const paintedOnceRef = useRef(false)
  // The first paint, held until the card is on screen; latest-wins, and the init cleanup drops
  // it because the chart its closure captured is being disposed.
  const pendingPaintRef = useRef<(() => void) | null>(null)
  const visibleRef = useRef(false) // opened once, by the observer below or by its absence
  const onClickRef = useRef(onClick)
  const onHoverRef = useRef(onHover)
  const onHoverEndRef = useRef(onHoverEnd)
  const onLegendChangeRef = useRef(onLegendChange)
  const onAxisHoverRef = useRef(onAxisHover)
  const onDataZoomRef = useRef(onDataZoom)
  const onWidthRef = useRef(onWidth)
  const independentRef = useRef(independentLines)
  // The latest view, and the view of the picture last painted: a paint whose view differs from the
  // one on screen is a change of view (see `view`).
  const viewRef = useRef(view)
  const paintedViewRef = useRef<string | undefined>(undefined)
  const legendSelectionRef = useRef<Record<string, boolean>>({})
  const pendingLegendRef = useRef(false)
  const manualZoomRef = useRef<ZoomWindow | null>(null)
  const requestedZoomRef = useRef<string | null>(null)
  // Month labels fitted to the measured width (2026-09-23 spec §C4): the last option apply()
  // painted — UNFITTED, so a refit always starts from the builder's own axis — and the label
  // forms it was fitted to, so a resize or a zoom that changes nothing costs nothing. Whether it
  // has a month axis at all (none: no refit work, ever), and the window the engine shows, kept
  // here so a resize never has to deep-clone the option back out of the engine to learn it.
  const paintedRef = useRef<EChartsOption | null>(null)
  const fitKeyRef = useRef('')
  const hasMonthAxesRef = useRef(false)
  const liveZoomRef = useRef<ZoomWindow | null>(null)

  // Latest-handler refs, refreshed after each render so the chart's listeners never
  // have to be rebound. Assigning during render trips react-hooks/refs ("Cannot update
  // ref during render"); an unkeyed effect is the sanctioned form. Safe on mount:
  // useRef seeds the first handlers, and events can only arrive after effects have run.
  useEffect(() => {
    onClickRef.current = onClick
    onHoverRef.current = onHover
    onHoverEndRef.current = onHoverEnd
    onLegendChangeRef.current = onLegendChange
    onAxisHoverRef.current = onAxisHover
    onDataZoomRef.current = onDataZoom
    onWidthRef.current = onWidth
    independentRef.current = independentLines
    viewRef.current = view
  })

  // The width, reported in the mount's own commit, before the held first paint (code re-review
  // 2): a page whose option reads it (the Overview's weekly axis) then builds the right option
  // before the chart paints. Left to the observer's first delivery, a frame later, it arrived
  // after the entrance had started, and the rebuilt option repainted the chart already-drawn —
  // cutting the entrance. The observer below reports every later change.
  useLayoutEffect(() => {
    const el = containerRef.current
    if (el && onWidthRef.current) onWidthRef.current(el.clientWidth)
  }, [])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    // Chrome (axes, legend, tooltip) comes from the REGISTERED theme, so a palette change
    // has to re-init. Register unconditionally rather than trusting that version 0 still
    // means the dark 'finance' theme echarts.ts registered at import: registration is one
    // map write, and doing it here makes every init self-contained — the name handed to
    // init() always holds the palette this render resolved, with no cross-module invariant
    // to keep. Series colors are handled by recolorOption in the effect below, not here.
    const name = registerThemeVersion(resolved, themeVersion)
    const chart = echarts.init(el, name)
    chart.on('click', (params) => onClickRef.current?.(params as EChartEventParams))
    chart.on('mouseover', (params) => onHoverRef.current?.(params as EChartEventParams))
    // mouseout fires per-item; globalout covers fast exits that skip it — without it a
    // cross-chart highlight would stick after the cursor leaves the canvas.
    chart.on('mouseout', () => onHoverEndRef.current?.())
    chart.on('globalout', () => onHoverEndRef.current?.())
    chart.on('legendselectchanged', (params) => {
      finishEntrance(chart)
      // Copied, not aliased: echarts mutates its own map on the next toggle.
      const selected = {
        ...(params as { selected: Record<string, boolean> }).selected,
      }
      legendSelectionRef.current = selected
      pendingLegendRef.current = onLegendChangeRef.current !== undefined
      onLegendChangeRef.current?.(selected)
    })
    // The category under the axis pointer (a category axis reports its index); none when it leaves.
    chart.on('updateAxisPointer', (params) => {
      const handler = onAxisHoverRef.current
      if (handler === undefined) return
      const axes = (params as { axesInfo?: { axisDim?: string; value?: unknown }[] }).axesInfo ?? []
      const x = axes.find((axis) => axis.axisDim === 'x')?.value
      handler(typeof x === 'number' ? x : null)
    })
    // The live window, read off the engine (the datazoom mirror's source, below).
    const liveZoom = (): ZoomWindow | null => {
      const zoom = (
        chart.getOption() as { dataZoom?: { startValue?: unknown; endValue?: unknown }[] }
      ).dataZoom?.[0]
      return zoom && typeof zoom.startValue === 'number' && typeof zoom.endValue === 'number'
        ? { startValue: zoom.startValue, endValue: zoom.endValue }
        : null
    }
    // Refit the month labels to the host's width and the live window (spec §C4) — and only when
    // the form actually changes. A zoom from 38 months to 13 earns the full month; a card
    // squeezed by the dock drops to the short one. The key is computed first and allocates
    // nothing; a change merges ONLY each month axis's label formatter and interval (never the
    // whole axis rebuilt from the last paint, whose stale keys would clobber anything merged
    // since). A chart with no month axis does no work at all.
    const refit = () => {
      const painted = paintedRef.current
      if (painted === null || !hasMonthAxesRef.current) return
      const key = monthAxesKey(painted, el.clientWidth, liveZoomRef.current)
      if (key === fitKeyRef.current) return
      fitKeyRef.current = key
      chart.setOption({ xAxis: monthAxesPatch(painted, el.clientWidth, liveZoomRef.current) } as EChartsOption)
    }
    chart.on('datazoom', () => {
      finishEntrance(chart)
      // The event's own payload is percent-based (and batch-shaped from inside zooms);
      // the RESOLVED category-axis indices live on the option — read them back, once.
      const window = liveZoom()
      if (window !== null) {
        manualZoomRef.current = window
        liveZoomRef.current = window
        onDataZoomRef.current?.(window)
      }
      // echarts triggers this after its own update cycle, so a merge here is legal.
      refit()
    })
    chartRef.current = chart
    lastStrippedRef.current = null
    if (instanceRef) instanceRef.current = chart
    // The browser fires this the moment observe() is called, carrying the size the chart was
    // just init'ed at; resize() there restarts every animator, killing the entrance (spec §6).
    // `animation.duration: 0`: while the dock's margin transitions (2026-09-13 spec §2.2) this
    // fires once per frame, and the engine's own update animation on each call would run on
    // top of the CSS motion — the resize is a refit, not a scene change.
    const observer = new ResizeObserver(() => {
      if (el.clientWidth !== chart.getWidth() || el.clientHeight !== chart.getHeight()) {
        // A card that changes size while its chart is still arriving (a feed that lands late and
        // reflows the page) carries the entrance on at the new size, from the same instant.
        const carried = suspendEntrance(chart)
        chart.resize({ animation: { duration: 0 } })
        refit()
        if (carried !== null) startEntrance(chart, independentRef.current, carried)
      }
      onWidthRef.current?.(el.clientWidth)
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      finishEntrance(chart)
      endDissolve(el)
      chart.dispose()
      chartRef.current = null
      lastStrippedRef.current = null
      pendingLegendRef.current = false
      pendingPaintRef.current = null
      paintedRef.current = null
      fitKeyRef.current = ''
      hasMonthAxesRef.current = false
      liveZoomRef.current = null
      if (instanceRef) instanceRef.current = null
    }
  }, [instanceRef, resolved, themeVersion])

  // `group` is deliberately NOT an init dependency (spec §6): a page that toggles the connect
  // group mid-life must not lose its instance. Declared after the init effect so it runs on the
  // fresh chart in the same commit (effects fire in declaration order), and keyed on the same
  // theme deps so a palette re-init re-connects — a disposed instance leaves its group by
  // itself, which is why the init cleanup never disconnects (that would unlink the siblings).
  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    // '' is echarts' own "no group": leaving the old name on a drilled-in chart would keep
    // relaying the siblings' axisPointer and zoom actions to a pie that cannot use them.
    chart.group = group ?? ''
    if (group !== undefined) echarts.connect(group)
  }, [group, instanceRef, resolved, themeVersion])

  // A chart below the fold used to spend its entrance off-screen and was already still by the
  // time it was scrolled to. One-shot gate (spec §6): the first animated paint waits until 20%
  // of the canvas is on screen. Guarded like PageFrame's sentinel — no observer, no waiting.
  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof IntersectionObserver === 'undefined') {
      visibleRef.current = true
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        // The initial delivery reports a sliver as intersecting, so the RATIO is the gate.
        if (!entries.some((e) => e.isIntersecting && e.intersectionRatio >= 0.2)) return
        observer.disconnect() // opened once per mount, never closed again
        visibleRef.current = true
        const pending = pendingPaintRef.current
        pendingPaintRef.current = null
        pending?.()
      },
      { threshold: 0.2 },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // The PRESENCE of a handler, never its identity: pages pass inline closures, and a fresh
  // function each render must never repaint the chart.
  const clickable = onClick !== undefined

  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    // The theme rides in the fingerprint so a palette change is never mistaken for a
    // zoom-only change (which would skip the rebuild and leave the old colors painted).
    // Second line of defence only: the init effect's lastStrippedRef reset already denies
    // the fast path its "equal to the last applied option" precondition after a rebuild.
    // `__reduced` is load-bearing in its own right: the applied option carries
    // `animation: false` under reduce, so a LIVE reduce → no-preference flip has to rebuild
    // to lift it. Without it the flip would find an unchanged fingerprint, take the fast
    // path (which the same flip has just re-enabled) and settle as a no-op — leaving the
    // chart animation-less until some unrelated data change repainted it.
    const labelSets = JSON.stringify(xAxesOf(option).map((axis) => axis.axisLabel?.customValues ?? null))
    const stripped = JSON.stringify({
      ...withoutLabelSets(option),
      dataZoom: undefined,
      __theme: resolved,
      __decals: decals,
      __reduced: reducedMotion,
      __clickable: clickable,
    })
    // The engine already animated a legend click. A controlled page echoes the
    // selection into its option. Rebuilding here cuts that transition short.
    if (pendingLegendRef.current) {
      pendingLegendRef.current = false
      if (lastStrippedRef.current && option.legend && !Array.isArray(option.legend) &&
          labelSets === lastLabelSetsRef.current &&
          requestedZoomRef.current === JSON.stringify(option.dataZoom ?? null)) {
        const previous = JSON.parse(lastStrippedRef.current)
        if (previous.legend && !Array.isArray(previous.legend)) {
          previous.legend.selected = legendSelectionRef.current
          if (JSON.stringify(previous) === stripped) {
            lastStrippedRef.current = stripped
            return
          }
        }
      }
    }
    // Zoom-only fast path (spec Addendum §A2): same option apart from the window → an
    // animated dataZoom ACTION morphs the series on the live instance; the notMerge
    // rebuild below is what used to make the chips snap. Settled as a no-op when the chart
    // already sits at the target (the drag/ctrl+wheel mirror's echo: datazoom event → page
    // state → option rebuild → same window). Under reduced motion a real window change skips
    // it (the rebuild with animation:false snaps, byte-identical to before), but the ECHO
    // still takes it: a rebuild there recreates the inside zoom under the user's pointer and
    // ends a drag after its first step (the 2026-09-23 code review, 2). The echo is told by
    // the window the datazoom mirror last read, so it costs no engine read.
    const live = liveZoomRef.current
    const echo =
      live !== null &&
      zoomWindow !== undefined &&
      live.startValue === zoomWindow.startValue &&
      live.endValue === zoomWindow.endValue
    // …and not while the chart is still arriving. A window that changes then was not picked by
    // the reader (their click on a range chip ends the entrance before it gets here): it is the
    // saved range landing with a late preferences feed. The morph would end the entrance a few
    // frames in, so that change takes the rebuild below, which carries the entrance on at the
    // new window.
    if (
      (!reducedMotion || echo) &&
      (echo || !entranceRunning(chart)) &&
      zoomWindow !== undefined &&
      lastStrippedRef.current !== null &&
      lastStrippedRef.current === stripped
    ) {
      // The echo needs no engine read: the window the mirror last read IS the target, and
      // getOption() deep-clones the whole option (every connected chart, every drag step).
      // Anything the fast path must still do on the echo belongs after this block.
      if (!echo) {
        const current = (
          chart.getOption() as { dataZoom?: { startValue?: unknown; endValue?: unknown }[] }
        ).dataZoom?.[0]
        if (
          current === undefined ||
          current.startValue !== zoomWindow.startValue ||
          current.endValue !== zoomWindow.endValue
        ) {
          finishEntrance(chart)
          chart.dispatchAction({
            type: 'dataZoom',
            startValue: zoomWindow.startValue,
            endValue: zoomWindow.endValue,
          })
        }
      }
      // The window morphs; whatever view it belongs to is the one on screen from here.
      paintedViewRef.current = viewRef.current
      // The new window's label set, merged — never a notMerge rebuild, which would cut the morph.
      if (labelSets !== lastLabelSetsRef.current) {
        // Labels refitted to a width that changed mid-entrance: the lines keep arriving.
        const carried = suspendEntrance(chart)
        chart.setOption({
          xAxis: xAxesOf(option).map((axis) => ({
            axisLabel: { customValues: axis.axisLabel?.customValues ?? null },
          })),
        })
        lastLabelSetsRef.current = labelSets
        if (carried !== null) startEntrance(chart, independentLines, carried)
      }
      return
    }
    // notMerge: pages always send complete options; merging stale series causes ghosts.
    // Reduced-motion is forced AFTER the spread — a page option must never re-enable
    // animation against the user's OS preference (Global rules a11y promise). The flag
    // alone is not enough: ripple animators ignore it, so quiesceRipples covers the gap.
    // animateEntrance suppresses the ENTRANCE only (animationDuration: 0) — update
    // animation must survive a cached paint, or the zoom morphs above and Projection's
    // trend-span toggles would snap until the first changed revalidation (Addendum §A2).
    // Light theme: swap every dark token hex in the finished option for its light twin.
    // Builders stay theme-blind (charts/recolor.ts). Dark is the identity.
    const themed =
      resolved === 'light' ? (recolorOption(option, lightFromDark) as EChartsOption) : option
    // Hovering one series fades the rest to half, not echarts' tenth (charts/blur.ts).
    const pointed = easeBlur(clickable ? themed : defaultCursor(themed))
    const base = reducedMotion ? quiesceRipples(pointed) : pointed
    // The mount's ONE entrance: the first paint animates in, and everything after it — a
    // revalidation, a scope change, the theme re-init that rebuilds the instance — repaints
    // already-drawn. Only the ENTRANCE duration is zeroed, so update animation still runs
    // (zoom morphs, Projection's trend-span toggles — Addendum §A2).
    const entrance = animateEntrance && !paintedOnceRef.current
    // Restated on EVERY series, not only at the root: buildTheme's per-type blocks and
    // SANKEY_MARKS' own MOTION are merged INTO the series, and echarts reads the series
    // first — a root-only rule leaves line/pie/sankey/treemap replaying the 450ms entrance
    // on every cached revisit, and leaves treemap animating under reduce (proved against
    // the engine in charts/motion.ssr.test.ts).
    const still = reducedMotion ? { animation: false } : entrance ? null : { animationDuration: 0 }
    const painted = still === null ? base : pinSeriesMotion(base, still)
    const apply = () => {
      // A repaint that lands while the entrance is still drawing was not asked for by the reader
      // (one they caused ends the entrance first, at their click): a feed arrived late, or the
      // page rebuilt its option around it. The new picture carries on from the same instant.
      // Finishing here instead cut the entrance to a few frames whenever a second feed landed
      // just behind the first, which on a slow connection is every visit.
      const carried = suspendEntrance(chart)
      // A still paint that creates a sankey's view — none on this instance yet (paintedRef is reset
      // with every init) — paints the sankey unanimated: echarts would otherwise leave its entrance
      // clip stuck, cutting the flow off on the right (charts/motion.ts, unclipSankeyEntrance).
      const shown = !entrance && !reducedMotion && !hasSankey(paintedRef.current) ? unclipSankeyEntrance(painted) : painted
      // A page may explicitly own legend/zoom state. Otherwise retain the user's
      // choices across data refreshes and theme rebuilds, including expanded charts.
      const rememberedLegend = legendSelectionRef.current
      const legends = painted.legend === undefined ? undefined : Array.isArray(painted.legend) ? painted.legend : [painted.legend]
      const requestedZoom = JSON.stringify(option.dataZoom ?? null)
      const keepManualZoom = zoomWindow === undefined && requestedZoomRef.current === requestedZoom
      const zooms = painted.dataZoom === undefined ? undefined : Array.isArray(painted.dataZoom) ? painted.dataZoom : [painted.dataZoom]
      if (!keepManualZoom) manualZoomRef.current = null
      requestedZoomRef.current = requestedZoom
      // Month labels fitted to the host's width and the window this paint will show (spec §C4):
      // the kept manual window, or (null) the option's own preset, which fitMonthAxes reads.
      liveZoomRef.current = keepManualZoom ? manualZoomRef.current : null
      hasMonthAxesRef.current = hasMonthAxes(painted)
      const fitted = fitMonthAxes(shown, containerRef.current?.clientWidth ?? 0, liveZoomRef.current)
      const stage = (entrance || carried !== null) && !reducedMotion && canStage(chart, shown)
      // A new VIEW of a chart that is standing finished and on screen: keep the picture it shows,
      // to dissolve from. Never over an entrance (first paint, or one carried on above), never
      // under reduced motion, and never for the first paint of a rebuilt instance.
      const leaving =
        viewRef.current !== paintedViewRef.current && !stage && !entrance && !reducedMotion &&
        paintedRef.current !== null && visibleRef.current
          ? holdPicture(chart)
          : null
      paintedViewRef.current = viewRef.current
      chart.setOption(
        {
          ...(stage ? layoutOption(fitted.option as EChartsOption) : fitted.option as EChartsOption),
          ...(legends ? { legend: legends.map((legend) => ({ ...legend, selected: { ...rememberedLegend, ...legend.selected } })) } : {}),
          ...(keepManualZoom && manualZoomRef.current && zooms ? { dataZoom: zooms.map((zoom) => ({ ...zoom, ...manualZoomRef.current })) } : {}),
          // Decals ride echarts' aria component; its own label generation is OFF because it
          // would overwrite the container's house aria-label with a generated sentence.
          ...(decals ? { aria: { enabled: true, label: { enabled: false }, decal: { show: true } } } : {}),
          ...(reducedMotion
            ? {
                animation: false,
                // notMerge: a bare tooltip object here would drop the page's own formatter.
                tooltip: { ...(painted as { tooltip?: object }).tooltip, transitionDuration: 0 },
              }
            : entrance ? {} : { animationDuration: 0 }),
        },
        { notMerge: true },
      )
      if (stage) startEntrance(chart, independentLines, carried ?? 0)
      else if (!reducedMotion && !entrance) settleStillLines(chart, shown)
      if (leaving !== null) dissolve(chart, leaving)
      paintedRef.current = painted
      fitKeyRef.current = fitted.key
      paintedOnceRef.current = true
      lastStrippedRef.current = stripped
      lastLabelSetsRef.current = labelSets
    }
    // Only an animated first paint waits: a cached or reduced-motion paint has no entrance to
    // protect, and the zoom fast path cannot fire meanwhile (lastStrippedRef stays null).
    if (entrance && !reducedMotion && !visibleRef.current) {
      pendingPaintRef.current = apply
      return
    }
    // A paint that happens NOW supersedes any held one: without this, a chart still below
    // the fold that takes a cached repaint (a scope flip) would redraw the OLD scope's data
    // when the observer finally ran the stale closure.
    pendingPaintRef.current = null
    apply()
    // `resolved` and `themeVersion` mirror the init effect's theme deps: that effect
    // disposes and rebuilds the instance on a palette change, and a rebuilt chart holds NO
    // option, so this effect must re-run in the same commit (effects fire in declaration
    // order) to repaint it. Dropping either dep leaves a blank canvas whenever the option
    // object itself is stable across the switch — which is the normal case, since pages
    // useMemo their options. `themeVersion` cannot move without `resolved` today
    // (ThemeProvider bumps it only when the palette changes); it is listed because the
    // init effect keys on it, and the two must not drift.
  }, [option, animateEntrance, independentLines, zoomWindow, resolved, themeVersion, reducedMotion, decals, clickable])

  return (
    <div
      ref={containerRef}
      // Unconditional: `ariaLabel` is required, so the role can never name an unlabelled
      // image (the hedge it replaced only existed while the prop was optional).
      role="img"
      aria-label={ariaLabel}
      style={{ height: height === 'fill' ? '100%' : height, width: '100%' }}
    />
  )
}
