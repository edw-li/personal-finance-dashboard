import { Component, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode, Ref } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, Maximize2, Minimize2, RotateCcw, Table2 } from 'lucide-react'
import type { EChartsOption } from '../charts/echarts'
import { finishEntrance } from '../charts/entrance'
import { legendGridTop, readoutPlotOption, readoutSpec, withCanvasLegend } from '../charts/readout'
import type { ZoomWindow } from '../charts/timeZoom'
import { anchorFromEvent, colorAt, initialZoomWindow, plainColor, sameZoom, selectionFromOption, selectionFromRow, stepFromOption, withChartAbout, withColorOf } from '../charts/selection'
import type { SelectionAnchor, SelectionUnits } from '../charts/selection'
import type { ChartSelection } from '../types/metrics'
import type { ExportTable } from '../utils/download'
import ChartExportMenu from './ChartExportMenu'
import ChartReadout from './ChartReadout'
import type { ReadoutHandle } from './ChartReadout'
import ChartTable from './ChartTable'
import ChartZoomHint from './ChartZoomHint'
import EChart from './EChart'
import type { EChartEventParams, EChartsInstance } from './EChart'
import InfoHint from './InfoHint'
import ChartSurface from './ChartSurface'
import { useDetailPanel } from './details/DetailPanelProvider'
import type { DetailPanelRequest } from './details/DetailPanelProvider'
import { InDialogContext, useInDialog } from './details/inDialog'
import SelectionDetail from './details/SelectionDetail'
import { stepWithMotion } from './dialog/stepMotion'
import BusyButton from './feedback/BusyButton'
import { usePageFrame } from './shell/PageFrame'
import { inputSince } from './shell/holdPosition'
import { useLocalSectionVisible } from './shell/localSectionContext'
import { prefersReducedMotion } from './useReducedMotion'
import { useChartDecals } from './useChartDecals'
import './panels.css'

// The one chart mount (chart spec §6): header · hint · controls · tools row · states · chart (the
// zoom hint lies over its corner) · table twin · footer. It never rewrites series — helpers inside builders carry
// everything data-shaped; this carries chrome and lifecycle. `animateEntrance` comes from the
// frame's context, so no page passes it. The shell `Segmented` renders every control a caller
// hands in; scope controls (range, owner, month) belong to the ScopeBar, never here.
/** A drill from one chart to another can leave the modal surface and land on the destination. */
export interface ChartCardHandle {
  collapse: () => void
  reveal: () => void
}

export interface ChartCardProps {
  independentLines?: boolean
  /** The value of this card's own mode control, when changing it draws a DIFFERENT picture (new
   *  series, a new scale): the plot then dissolves to the new view instead of cutting (EChart). */
  view?: string
  ref?: Ref<ChartCardHandle>
  /** Eyebrow, sentence case. */
  title: string
  /** InfoHint copy — required. */
  hint: string
  /** One sentence: what the chart SHOWS — required, forwarded to EChart. */
  ariaLabel: string
  option: EChartsOption | null
  /** The sentence shown when option is null — required, no default prose. */
  empty: string
  /** {exportName}.png / .csv; the PNG caption's slug. */
  exportName: string
  /** Enables CSV and the Table twin. */
  csv?: () => ExportTable
  /** "as of Aug 14, 2026" — the PNG caption's second line. */
  caption?: string
  height?: number
  /** Chart-local Segmented(s) — never scope controls. */
  controls?: ReactNode
  /** Rare: the drill-in's "All months" button, a Retry. */
  actions?: ReactNode
  /** What changes with the data — a result line, a warning, a caveat — and pickers or links. A
   *  standing note on how to read the chart belongs in `hint` instead (2026-12-15 calmer chart cards). */
  footer?: ReactNode
  /** A header strip under the title: the movers card's "from → to" line (spec §4.2). */
  lede?: ReactNode
  /** A second column beside the plot — Allocation's ranked table, Spending's legend list (2026-09-13
   *  spec §12). The body becomes `.chart-card-body.chart-card-with-aside`, one column under 900px of
   *  CARD width (the card is the container-query root). */
  aside?: ReactNode
  /** Frame the plot column with its own legend while preserving chart tools and expansion. */
  renderPlot?: (plot: ReactNode) => ReactNode
  /** Lays ChartZoomHint over the plot; the option carries the dataZoom. */
  zoomable?: boolean
  /** echarts.connect group for same-axis siblings. */
  group?: string
  /** Card-local revalidation: the previous render holds under a dim (a skeleton only when
   *  there is nothing to hold). */
  busy?: boolean
  /** Card-local advisory — never the page banner. */
  error?: string | null
  span?: 6 | 12
  /** Grow the plot to the card's height inside a stretched grid row (2026-09-25 polish spec §3.1,
   *  contract C5): the card ends on its partner's line and the extra height goes to the chart, not
   *  to a blank band under the footer. `height` stays the plot's floor. On by default at span 6 —
   *  every half-width card has a partner — and passed explicitly by the Overview's Net worth trend.
   *  Never with an `aside`: that plot sits inside the aside wrapper, which does not grow. */
  fill?: boolean
  /** Reserve the controls row to align plots in a pair of charts. */
  reserveControls?: boolean
  // Pass-through to EChart.
  onClick?: (params: EChartEventParams) => void
  onHover?: (params: EChartEventParams) => void
  onHoverEnd?: () => void
  instanceRef?: { current: EChartsInstance | null }
  onLegendChange?: (selected: Record<string, boolean>) => void
  onDataZoom?: (window: { startValue: number; endValue: number }) => void
  /** The chart's measured width, for an option whose labels depend on it (code review 5). */
  onWidth?: (width: number) => void
  zoomWindow?: ZoomWindow
  /** Domain adapters read source data and attach real identifiers/source links. */
  selectionAdapter?: (params: EChartEventParams) => ChartSelection | null
  /** What the generic adapter's series data is, as the chart's tooltip prints it (2026-12-09 dialog
   *  surfaces spec §10.2, review C3): one unit for every series, or a per-series map with a `default`.
   *  The Table twin's rows read it too, a map's keys naming columns as well (review minor 2). Every card
   *  that leaves a click or a row to the generic readers passes one (mounts.audit.test.ts). */
  selectionUnit?: SelectionUnits
  /** A pie's whole, worded as its tooltip words it — "tax", "the month" (review I12). */
  shareOf?: string
  rowSelection?: (row: (string | number)[], index: number) => ChartSelection | null
  selection?: ChartSelection | null
  onSelectionChange?: (selection: ChartSelection | null) => void
  /** Release page-owned transient detail without resetting filters such as the viewed month. */
  onDetailClose?: () => void
  renderSelection?: (selection: ChartSelection) => ReactNode
  /** Owner/entity/scenario boundary. A changed key immediately hides stale selections. */
  selectionScopeKey?: string
  independentRangeLabel?: string
  allowExpand?: boolean
  /** Let controls wrap alongside the title on cards with a short header. */
  inlineTools?: boolean
  /** Keep a long legend on one line. ECharts only shows the pager if it overflows. */
  scrollLegend?: boolean
  /** The legend row reads the chart (charts/readout.ts): each series' value — and in a stack its
   *  share — at the column under the pointer, the column marked by a soft band instead of a floating
   *  box. At rest it reads the latest column, or `rest`: the page's selected month, as a category
   *  index. Opted into card by card; an option that cannot carry one (not a category time axis, more
   *  than eight series) keeps its tooltip whatever this says. */
  readout?: boolean | { rest?: number | null }
}

/** A selection's neighbour, as stepFromOption finds it. */
interface Neighbour { selection: ChartSelection; anchor: SelectionAnchor }

/** Where a selection came from — it decides the dialog's way back (review M16, P1-1). */
type InspectFrom = 'canvas' | 'row' | 'step'

/** ‹ or ›, named after the neighbour it selects (spec §3.4), drawn as the dialog header's own Back and
 *  Close are. At either end it is quiet — aria-disabled, never natively disabled, so the caret it
 *  holds stays — and a press does nothing. */
function StepButton({ name, target, icon, onStep }: {
  name: 'Previous' | 'Next'
  target: Neighbour | null
  icon: ReactNode
  onStep: (target: Neighbour) => void
}) {
  const label = target === null ? name : `${name}: ${target.selection.label}`
  return <BusyButton type="button" className="dialog-icon-button" aria-label={label} title={label} inert={target === null}
    onClick={() => { if (target !== null) onStep(target) }}>{icon}</BusyButton>
}

interface LetGoProps {
  held: boolean
  onLetGo: () => void
}

/** A selection the page lets go takes its dialog with it (round 3, the Taxes lane review), and the provider
 *  copies the dialog as it closes, for the exit fade. The commit that lets the selection go also takes the
 *  detail out of the dialog, children first, before any effect runs: getSnapshotBeforeUpdate is the one hook
 *  that runs before ANY of a commit's DOM changes, so the close is asked there, while the dialog is as the
 *  reader saw it — the means F1's <Dialog> takes for its own exit copy (review I-1). Renders nothing. */
class LetGo extends Component<LetGoProps> {
  getSnapshotBeforeUpdate(previous: Readonly<LetGoProps>): null {
    if (previous.held && !this.props.held) this.props.onLetGo()
    return null
  }

  // React pairs getSnapshotBeforeUpdate with componentDidUpdate; there is nothing to do after.
  componentDidUpdate(): void {}

  render(): null {
    return null
  }
}

export default function ChartCard({
  ref, title, hint, ariaLabel, option, empty, exportName, csv, caption, height = 320, controls, actions, footer, lede, aside, renderPlot,
  zoomable = false, group, busy = false, error = null, span = 12, fill, reserveControls = false, inlineTools = false, scrollLegend = false,
  onClick, onHover, onHoverEnd, instanceRef, onLegendChange, onDataZoom, onWidth, zoomWindow, independentLines, view,
  selectionAdapter, selectionUnit, shareOf, rowSelection, selection, onSelectionChange, onDetailClose, renderSelection, selectionScopeKey = '', independentRangeLabel, allowExpand = true,
  readout = false,
}: ChartCardProps) {
  const { fromCache } = usePageFrame()
  // C5: a half-width card fills unless it says otherwise; an aside card never does (above).
  const filled = aside === undefined && (fill ?? span === 6)
  const patterns = useChartDecals()
  const readoutOn = readout !== false
  const readoutRest = typeof readout === 'object' ? readout.rest ?? null : null
  const spec = useMemo(() => (readoutOn ? readoutSpec(option) : null), [readoutOn, option])
  const plotOption = useMemo(() => {
    const scrolled = !scrollLegend || !option?.legend || Array.isArray(option.legend) || option.legend.type === 'scroll'
      ? option
      : { ...option, legend: { ...option.legend, type: 'scroll' as const } }
    // A readout card's canvas legend is hidden, but an export shows it again: on one line still.
    return scrolled !== null && spec !== null ? readoutPlotOption(scrolled, spec, { patterns }) : scrolled
  }, [option, scrollLegend, spec, patterns])
  // The readout owns the column it reads; the card only relays to it, so a pointer crossing the plot
  // never re-renders the card (or anything it holds).
  const readoutRef = useRef<ReadoutHandle>(null)
  const plotRef = useRef<HTMLDivElement>(null)
  const [tableOpen, setTableOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const activeView = useLocalSectionVisible()
  if (!activeView && expanded) setExpanded(false)
  // `anchor`: where a generic-adapter selection sits in its chart, so ‹ › can step from it (spec §3.4).
  const [inspection, setInspection] = useState<{ scope: string; value: ChartSelection | null; blocked?: ChartSelection | null; anchor?: SelectionAnchor | null }>({ scope: selectionScopeKey, value: null })
  if (inspection.scope !== selectionScopeKey) setInspection({ scope: selectionScopeKey, value: null, blocked: selection })
  const selected = inspection.scope !== selectionScopeKey ? null : selection === undefined ? inspection.value : selection === inspection.blocked ? null : selection
  // Inside a dialog (2026-12-09 dialog surfaces spec §10.1–10.2, review C6, I17, I11) a selection shows
  // inline, so no chart stacks a second dialog over the one it sits in; the card offers no Expand (a
  // native top-layer dialog fights the dialog's own trap) and no Export (its popover would be clipped by
  // the dialog's scroller) — only the Table twin.
  const inDialog = useInDialog()
  const providerPanel = useDetailPanel()
  const panel = inDialog ? null : providerPanel
  const openPanel = panel?.open
  const closePanel = panel?.close
  const updatePanel = panel?.update
  const panelId = `chart:${exportName}`
  // This card's explain dialog is the one on top (review P2 minor 3): only then does a selection step.
  const dialogUp = panel !== null && panel.activeId === panelId
  // Only a selection the generic adapter made can be stepped; a domain adapter or a legacy handler owns its own.
  const generic = selectionAdapter === undefined && onClick === undefined
  // Render live detail content from this tree. The panel receives a stable host, so
  // parent renders can refresh its values without reopening a dismissed selection. The host's
  // parent is the stage a ‹ › step lays its still copy on (dialog/stepMotion.ts, explain.css).
  const [detailHost] = useState(() => document.createElement('div'))
  const panelContent = useMemo(() => <div className="explain-stage" ref={(node) => {
    if (node && detailHost.parentNode !== node) node.appendChild(detailHost)
    else if (!node) detailHost.parentNode?.removeChild(detailHost)
  }} />, [detailHost])
  // The ‹ › controls sit in the dialog's header (spec §3.4) by the same idiom: the open dialog is handed a
  // stable slot (the effect after `stepping` below) and the live buttons are portaled into its host, so a
  // step re-renders them and reopens nothing.
  const [stepHost] = useState(() => Object.assign(document.createElement('span'), { className: 'explain-step' }))
  const stepSlot = useMemo(() => generic ? <span className="explain-step-slot" ref={(node) => {
    if (node && stepHost.parentNode !== node) node.appendChild(stepHost)
    else if (!node) stepHost.parentNode?.removeChild(stepHost)
  }} /> : undefined, [generic, stepHost])
  const previousScope = useRef(selectionScopeKey)
  const initialZoom = initialZoomWindow(option, zoomWindow)
  const [zoom, setZoom] = useState<{ baseline: ZoomWindow | null; manual: ZoomWindow | null; scope: string }>({ baseline: initialZoom, manual: null, scope: selectionScopeKey })
  // A new page preset replaces the baseline; an echoed manual gesture does not.
  if (zoom.scope !== selectionScopeKey || (!sameZoom(initialZoom, zoom.baseline) && !sameZoom(initialZoom, zoom.manual))) {
    setZoom({ baseline: initialZoom, manual: null, scope: selectionScopeKey })
  }
  // Whether the reader has zoomed this chart since it mounted: the touch "Pinch to zoom" line has
  // done its job then, and goes for good. A page preset's window is not the reader's gesture.
  const [zoomedOnce, setZoomedOnce] = useState(false)
  // The export menu needs the live instance. A caller's ref is honoured (SpendingPage
  // dispatches highlights into its bars); otherwise the card keeps its own. Either way the
  // object handed to EChart is stable — a fresh one would re-init the chart every render.
  const ownRef = useRef<EChartsInstance | null>(null)
  const chartRef = instanceRef ?? ownRef
  // The card itself: what a drill asks the detail panel to hold in place while the dock opens
  // and the page narrows around it (2026-09-23 spec §C10).
  const cardRef = useRef<HTMLElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  // Since when the card has been in view with a drawn chart (review round 1); null while it is not.
  // The hold is for a selection the READER changes under a chart already in front of them — a
  // click, a month-ribbon pick: an input after this moment. On arrival — a new page,
  // Back, a section coming into view, a ?month= the URL carried landing after the data — the page's
  // own scroll restore has to win: holding the chart there put Back to /spending?month=… at 583
  // instead of the 520 it left, and "Open spending" at 65 instead of the page's top.
  const settledAtRef = useRef<number | null>(null)
  const drawn = option !== null
  // Expanded, the card sits in the modal dialog's top layer, where no page scroll can move it: a
  // hold there only ran the page behind it away (code review: 1200 → 739). Synced in a LAYOUT
  // effect so the passive cleanup that closes the dock on Expand already reads it.
  const expandedRef = useRef(expanded)
  useLayoutEffect(() => {
    expandedRef.current = expanded
  }, [expanded])
  // Asked by the detail panel at the moment the dock moves the page (its open, its last close).
  const anchorIfInView = useCallback((): HTMLElement | null => {
    const card = cardRef.current
    const settledAt = settledAtRef.current
    if (card === null || expandedRef.current || settledAt === null || !inputSince(settledAt)) return null
    const { top, bottom } = card.getBoundingClientRect()
    return bottom > 0 && top < window.innerHeight ? card : null
  }, [])
  const showTable = tableOpen && csv !== undefined && option !== null
  const table = showTable && csv ? csv() : null
  // The Table twin opens where the reader is looking (2026-09-25 polish spec §5.5, MOTION-11): under a
  // tall chart it opened below the fold and the click looked like it did nothing. Only the click that
  // OPENS it scrolls — `nearest`, so a twin already on screen stays put — smoothly unless the reader
  // asked for less motion. In the Expand dialog it scrolls the dialog, the twin's own scroller.
  const revealTableRef = useRef(false)
  const toggleTable = () => {
    revealTableRef.current = !tableOpen
    setTableOpen((open) => !open)
  }
  useEffect(() => {
    if (!showTable || !revealTableRef.current) return
    revealTableRef.current = false
    cardRef.current
      ?.querySelector<HTMLElement>('.chart-table')
      ?.scrollIntoView?.({ block: 'nearest', behavior: prefersReducedMotion() ? 'instant' : 'smooth' })
  }, [showTable])
  const releaseDetail = useCallback(() => {
    setInspection(current => current.value === null ? current : { scope: current.scope, value: null })
    onDetailClose?.()
  }, [onDetailClose])
  const dismissSelection = useCallback(() => {
    setInspection({ scope: selectionScopeKey, value: null })
    onSelectionChange?.(null)
  }, [onSelectionChange, selectionScopeKey])
  const clearSelection = useCallback(() => {
    dismissSelection()
    closePanel?.(panelId)
  }, [dismissSelection, closePanel, panelId])
  // The explain dialog (spec §3.4): size m, named after the selection, the chart its subtitle. Its ‹ ›
  // slot joins it apart (below), so nothing that comes and goes with the dialog reopens a closed one.
  // `words` is what an open dialog takes again when they change (decision D23, below).
  const words = useCallback((current: ChartSelection) => ({
    title: current.label, subtitle: title, content: panelContent, contextKey: selectionScopeKey, anchor: anchorIfInView, size: 'm' as const,
  }), [title, panelContent, selectionScopeKey, anchorIfInView])
  // The title's dot (2026-12-09 dialog polish spec §8.1, D42): the colour the selection carries, set with each open —
  // a selection without one clears the last one's — and never with `words`, so an open dialog keeps the colour of the
  // theme it opened in until the next selection.
  const request = useCallback((current: ChartSelection, returnTo?: HTMLElement | null): DetailPanelRequest => ({
    id: panelId, ...words(current), onClose: releaseDetail, accent: plainColor(current.color), ...(returnTo ? { returnTo } : {}),
  }), [panelId, words, releaseDetail])
  // Decision D23: a closed explain dialog never reopens by itself. What this card has already shown, by
  // scope and selection id; the reader's own acts open the dialog themselves, whatever it has shown.
  const shownKey = useRef<string | null>(null)
  // <LetGo> calls it as the page lets the selection go: closing a dialog that is not open does nothing.
  const letGo = useCallback(() => closePanel?.(panelId), [closePanel, panelId])
  // The chart heading is a stable return target for a canvas click. Table
  // inspections and steps retain the focused control through the provider.
  const inspect = (next: ChartSelection, anchor: SelectionAnchor | null, from: InspectFrom) => {
    finishEntrance(chartRef.current)
    setInspection({ scope: selectionScopeKey, value: next, anchor })
    onSelectionChange?.(next)
    shownKey.current = `${selectionScopeKey}\n${next.id}`
    if (expanded || !activeView || !openPanel) return
    const focused = document.activeElement
    const toChart = from === 'canvas' || !(focused instanceof HTMLElement) || focused === document.body
    openPanel(request(next, toChart ? headingRef.current : null))
  }
  // Spec §3.4 item 3: a selection that says nothing about itself is explained by the card's hint.
  const shown = useMemo(() => selected === null ? null : withChartAbout(selected, hint), [selected, hint])
  const selectionContent = useMemo(() => shown === null ? null : renderSelection
    ? renderSelection(shown)
    : <SelectionDetail selection={shown} chartTitle={title} onClear={panel && !expanded ? undefined : clearSelection} />,
  [shown, renderSelection, title, clearSelection, expanded, panel])
  // A selection the page sets (a ?month= on arrival) opens its dialog as the panel always did (review
  // minor 1); focus returns to the chart heading. A dialog already open keeps its own.
  // Decision D23: once per selection id in a scope — a new ?month= opens, and nothing else does. The
  // same selection rebuilt by a refetch, a title that follows the data, a section shown again or an
  // Expand put away leave a closed dialog closed; an open one takes the new words (update reopens
  // nothing and leaves a dialog opened over it in place). A selection shown inline in Expand counts as shown.
  // A selection the page lets go — its own Clear selection, in a page's own detail — takes its dialog
  // with it, which would hold nothing now (round 3, the Taxes lane review; <LetGo> asks for the close
  // before that commit empties the dialog), and its id is new again.
  useEffect(() => {
    if (!selected) {
      shownKey.current = null
      return
    }
    if (!activeView) return
    const key = `${selectionScopeKey}\n${selected.id}`
    if (shownKey.current === key) {
      updatePanel?.(panelId, words(selected))
      return
    }
    shownKey.current = key
    if (!expanded) openPanel?.(request(selected, headingRef.current))
  }, [selected, expanded, activeView, selectionScopeKey, panelId, openPanel, updatePanel, words, request])
  // ‹ › (spec §3.4, review M10): the neighbours of a generic selection while its dialog is open (P2 minor 3) —
  // never for an inline selection — inside the window the chart shows, selected exactly as a click on
  // them would be. A selection with no neighbour either way offers no ‹ › at all.
  const stepAnchor = selected !== null && inspection.value !== null && inspection.value.id === selected.id ? inspection.anchor ?? null : null
  const stepOptions = { unit: selectionUnit, shareOf, window: zoom.manual ?? zoom.baseline }
  const neighbours = generic && dialogUp && !expanded && activeView && option !== null && stepAnchor !== null
    ? { previous: stepFromOption(option, stepAnchor, -1, exportName, stepOptions), next: stepFromOption(option, stepAnchor, 1, exportName, stepOptions) }
    : null
  const stepping = neighbours !== null && (neighbours.previous !== null || neighbours.next !== null)
  // `direction` is the way of travel (spec §3.1, D44): 1 for ›, -1 for ‹. The outgoing content cross-fades out
  // as the new one fades in, 12px toward the side it leaves by; a step during a step starts again from the screen.
  const step = (target: Neighbour | null, direction: -1 | 1) => {
    if (target === null) return
    // The neighbour's dot (D42): the colour a click on it would carry, read back from the chart the reader sees.
    const color = colorAt(chartRef.current, target.anchor)
    const next = color === undefined ? target.selection : { ...target.selection, color }
    stepWithMotion(detailHost, direction, () => inspect(next, target.anchor, 'step'))
  }
  // The open dialog holds the ‹ › slot only while there is something to step (review P2 minor 2): a row
  // selection, a page adapter's selection or a one-point chart leaves no empty slot in its header. Before paint, so
  // the header never draws without the pair it is about to get.
  useLayoutEffect(() => {
    if (stepSlot !== undefined) updatePanel?.(panelId, { actions: stepping ? stepSlot : undefined })
  }, [updatePanel, panelId, stepping, stepSlot])
  // ArrowLeft / ArrowRight step while the dialog itself or its ‹ › hold the caret — never from a field or
  // any other control, which keep their own arrow keys (plan E9). Read through a ref: the listener stays.
  const stepByKey = useRef<(direction: -1 | 1) => void>(() => {})
  useEffect(() => {
    stepByKey.current = (direction) => step(direction === -1 ? neighbours?.previous ?? null : neighbours?.next ?? null, direction)
  })
  useEffect(() => {
    if (!stepping) return
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      const dialog = detailHost.closest('[role="dialog"]')
      const target = event.target
      if (dialog === null || !(target instanceof Node) || (target !== dialog && !stepHost.contains(target))) return
      event.preventDefault()
      stepByKey.current(event.key === 'ArrowLeft' ? -1 : 1)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [stepping, detailHost, stepHost])
  // AFTER the open effect on purpose: a commit that opens the panel still reads what the commit
  // before it left, so the open that arrives with the page, with the chart's first drawing or
  // with its section never holds. Stamped once per settling, not per render.
  useEffect(() => {
    settledAtRef.current = activeView && drawn ? performance.now() : null
  }, [activeView, drawn])
  useEffect(() => {
    if (previousScope.current !== selectionScopeKey) {
      previousScope.current = selectionScopeKey
      onSelectionChange?.(null)
    }
  }, [selectionScopeKey, onSelectionChange])
  useEffect(() => () => closePanel?.(panelId), [closePanel, panelId, selectionScopeKey, activeView, expanded])
  // StrictMode's rehearsal (main.tsx, development only) unmounts and mounts every card again: the line
  // above closes the dialog the first mount opened, so the second must open it again, as production
  // never closed it (decision D23). Only an unmount forgets what was shown — never a hidden section.
  useEffect(() => () => { shownKey.current = null }, [])
  const closeExpanded = () => {
    setExpanded(false)
    releaseDetail()
  }
  useImperativeHandle(ref, () => ({
    collapse() {
      if (expanded) closeExpanded()
    },
    reveal() {
      const card = cardRef.current
      if (!card || !activeView) return
      headingRef.current?.focus({ preventScroll: true })
      const { top, bottom } = card.getBoundingClientRect()
      const inset = parseFloat(getComputedStyle(card).scrollMarginTop) || 0
      if (top >= inset && bottom <= window.innerHeight) return
      // Jump over long grids rather than scrolling past every row on the way back.
      const jump = prefersReducedMotion() || Math.abs(top - inset) > window.innerHeight
      card.scrollIntoView?.({ block: 'start', behavior: jump ? 'instant' : 'smooth' })
    },
  }))
  const handleClick = (params: EChartEventParams) => {
    if (selectionAdapter) {
      const next = selectionAdapter(params)
      if (next) inspect(next, null, 'canvas')
    } else if (onClick) {
      // Existing domain handlers keep working until their page supplies a typed adapter.
      onClick(params)
    } else if (option) {
      const next = selectionFromOption(option, params, exportName, { unit: selectionUnit, shareOf })
      // The dot (D42): the colour the clicked element was drawn in, for the generic selection IS that element. A page's
      // adapter decides what its selection is — the month a stacked segment opens is no segment's colour — so it
      // dots its own selection where that is the element clicked (withColorOf), or leaves it without one.
      if (next) inspect(withColorOf(next, params), anchorFromEvent(option, params), 'canvas')
    }
  }
  // A row of the Table twin: the generic card's units reach its numbers too (review minor 2).
  const inspectRow = (next: ChartSelection) => inspect(next, null, 'row')
  const handleZoom = (window: ZoomWindow) => {
    if (!sameZoom(zoom.baseline, window)) setZoomedOnce(true)
    setZoom((current) => ({ ...current, manual: sameZoom(current.baseline, window) ? null : window }))
    onDataZoom?.(window)
  }
  // The readout's keyboard moves mark their column with the same band the pointer draws: the axis
  // pointer, shown at the column's x without its (switched off) box. The engine's own event then
  // tells the readout, exactly as a pointer would.
  const markColumn = (column: number | null) => {
    const chart = chartRef.current
    if (!chart) return
    if (column === null) {
      chart.dispatchAction({ type: 'hideTip' })
      return
    }
    const x = chart.convertToPixel({ xAxisIndex: 0 }, column)
    if (typeof x === 'number') chart.dispatchAction({ type: 'showTip', x, y: chart.getHeight() / 2 })
  }
  // A readout item is the legend item: the engine's own toggle, so legendselectchanged, EChart's
  // remembered picks and a page's onLegendChange mirror all run exactly as for a canvas legend click.
  const toggleSeries = (name: string) => {
    chartRef.current?.dispatchAction({ type: 'legendToggleSelect', name })
  }
  const relayLegend = (picked: Record<string, boolean>) => {
    readoutRef.current?.legend(picked)
    onLegendChange?.(picked)
  }
  const resetZoom = () => {
    if (!zoom.baseline) return
    chartRef.current?.dispatchAction({ type: 'dataZoom', ...zoom.baseline })
    setZoom((current) => ({ ...current, manual: null }))
    onDataZoom?.(zoom.baseline)
  }

  let body: ReactNode
  if (plotOption === null) {
    body = busy ? (
      <>
        <p className="visually-hidden" role="status">Loading…</p>
        <div className="skeleton chart-card-skeleton" aria-hidden="true" style={{ height }} />
      </>
    ) : (
      <p className="empty-note">{error ?? empty}</p>
    )
  } else {
    const optionLegend = option === null || Array.isArray(option.legend) ? undefined : option.legend
    body = (
      <>
      {spec !== null && (
        <ChartReadout
          spec={spec}
          optionSelected={(optionLegend as { selected?: Record<string, boolean> } | undefined)?.selected}
          rest={readoutRest}
          window={zoom.manual ?? zoom.baseline}
          onToggle={toggleSeries}
          onMark={markColumn}
          plotRef={plotRef}
          title={title}
          patterns={patterns}
          handleRef={readoutRef}
        />
      )}
      <div
        ref={plotRef}
        className={`loading-dim${busy ? ' is-loading' : ''}${zoomable ? ' chart-plot-zoomable' : ''}${spec !== null ? ' chart-readout-plot' : ''}`}
        {...(spec !== null
          ? {
              // The plot takes the focus so the keyboard can read it: ← → a column, Home and End the
              // ends of what it shows, Escape back to rest.
              tabIndex: 0,
              role: 'group',
              'aria-label': `${title}. Use the left and right arrow keys to read each column.`,
              onKeyDown: (event: ReactKeyboardEvent) => {
                if (event.altKey || event.ctrlKey || event.metaKey) return
                if (readoutRef.current?.key(event)) {
                  event.preventDefault()
                  event.stopPropagation()
                }
              },
              onBlur: () => readoutRef.current?.blur(),
              onPointerDown: (event: ReactPointerEvent) => readoutRef.current?.pointerDown(event.pointerType),
            }
          : {})}
      >
        <EChart
          option={plotOption}
          height={expanded || filled ? 'fill' : height}
          ariaLabel={ariaLabel}
          animateEntrance={!fromCache}
          independentLines={independentLines}
          view={view}
          group={group}
          onClick={handleClick}
          onHover={onHover}
          onHoverEnd={onHoverEnd}
          instanceRef={chartRef}
          onLegendChange={spec !== null ? relayLegend : onLegendChange}
          onAxisHover={spec !== null ? (column) => readoutRef.current?.axis(column) : undefined}
          onDataZoom={handleZoom}
          onWidth={onWidth}
          zoomWindow={zoomWindow}
        />
        {/* Over the plot's corner, not in a row of its own: the row it used to keep went to the plot. */}
        {zoomable && <ChartZoomHint zoomed={zoomedOnce} />}
      </div>
      </>
    )
  }

  // Keep the toolbar slot in every state so loading a chart never moves the plot.
  // The tools are quiet icons (2026-12-15 calmer chart cards, the owner's call: icons only), each named
  // as its words named it and with those words as its tooltip. Reset zoom comes and goes, so it sits
  // FIRST, in a place a zoomable card holds for it from the start (hidden, out of the tab order and
  // the accessibility tree, until there is a zoom to reset): a header with no room to spare would
  // otherwise wrap its tools onto a second line at the first zoom and drop the whole plot with them.
  const tools = (
    <div className="chart-card-row chart-card-row-export">
      {option !== null && (
        <div className="chart-card-utility">
          {independentRangeLabel && <span className="chart-independent-range">{independentRangeLabel}</span>}
          {zoomable && <button type="button" className="button chart-tool chart-reset-zoom" aria-label="Reset zoom" title="Reset zoom" onClick={resetZoom} style={zoom.manual ? undefined : { visibility: 'hidden' }}><RotateCcw size={16} aria-hidden="true" /></button>}
          {allowExpand && !inDialog && <button type="button" className="button chart-tool" data-chart-collapse={expanded || undefined} aria-label={expanded ? `Close expanded ${title}` : `Expand ${title}`} title={expanded ? 'Close expanded chart' : 'Expand'} onClick={expanded ? closeExpanded : () => setExpanded(true)}>{expanded ? <Minimize2 size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}</button>}
          {inDialog
            ? csv !== undefined && <button type="button" className="button chart-tool" aria-pressed={showTable} aria-label="Table" title={showTable ? 'Hide table' : 'Show table'} onClick={toggleTable}><Table2 size={16} aria-hidden="true" /></button>
            : <ChartExportMenu
              config={{ name: exportName, csv, title, caption }}
              getChart={() => {
                finishEntrance(chartRef.current)
                const chart = chartRef.current
                // A readout card's canvas draws no legend; its picture still carries one.
                return chart !== null && spec !== null && option !== null ? withCanvasLegend(chart, legendGridTop(option)) : chart
              }}
              tableShown={showTable}
              onToggleTable={csv === undefined ? undefined : toggleTable}
            />}
        </div>
      )}
    </div>
  )

  return (
    <>
    <LetGo held={selected !== null} onLetGo={letGo} />
    {/* React context follows the React tree, not the portal: the content says itself that it is in a dialog. */}
    {selected && panel && !expanded && createPortal(<InDialogContext.Provider value={true}>{selectionContent}</InDialogContext.Provider>, detailHost)}
    {stepping && neighbours !== null && createPortal(<>
      <StepButton name="Previous" target={neighbours.previous} onStep={(target) => step(target, -1)} icon={<ChevronLeft size={14} aria-hidden="true" />} />
      <StepButton name="Next" target={neighbours.next} onStep={(target) => step(target, 1)} icon={<ChevronRight size={14} aria-hidden="true" />} />
    </>, stepHost)}
    <ChartSurface title={title} expanded={expanded} onClose={closeExpanded} span={span}>
    <section
      ref={cardRef}
      className={`card chart-card span-${span}${filled ? ' chart-card-fill' : ''}${aside !== undefined ? ' chart-card-has-aside' : ''}`}
      // The configured plot height as a variable: a filling plot's floor (chartInteractions.css) and
      // the Allocation aside's cap (allocation.css) read it.
      style={{ '--chart-h': `${height}px` } as CSSProperties}
    >
      <div className={inlineTools ? 'chart-card-header chart-card-header-inline' : 'chart-card-header'}>
        <h2 className="eyebrow" ref={headingRef} tabIndex={-1}>
          {title}
          <InfoHint text={hint} />
        </h2>
        {(controls !== undefined || actions !== undefined || reserveControls) && (
          <div className="chart-card-controls">
            {controls}
            {actions}
          </div>
        )}
        {inlineTools && tools}
      </div>
      {lede !== undefined && <div className="chart-lede">{lede}</div>}
      {!inlineTools && tools}
      {option !== null && error !== null && (
        <p className="chart-card-error" role="status">{error}</p>
      )}
      {aside !== undefined
        ? <div className="chart-card-body chart-card-with-aside"><div className="chart-card-plot">{renderPlot ? renderPlot(body) : body}</div><div className="chart-card-aside">{aside}</div></div>
        : body}
      {/* Expanded, the card sits in a native modal dialog: a chart inside its selection is in one too. */}
      {selected && (!panel || expanded) && <div className="chart-inline-selection"><InDialogContext.Provider value={inDialog || expanded}>{selectionContent}</InDialogContext.Provider></div>}
      {table && <ChartTable table={table} caption={`${title} — data table`} selectedId={!panel || expanded || dialogUp ? selected?.id : undefined} onSelect={inspectRow}
        rowSelection={rowSelection ?? ((row, index) => selectionFromRow(table, row, index, exportName, selectionUnit))} />}
      {footer !== undefined && <div className="chart-card-row chart-card-row-caption">{footer}</div>}
    </section>
    </ChartSurface>
    </>
  )
}
