import { useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, Ref } from 'react'
import { readoutAt } from '../charts/readout'
import type { ReadoutSpec } from '../charts/readout'
import type { ZoomWindow } from '../charts/timeZoom'
import './chartReadout.css'

// The legend row that reads the chart (charts/readout.ts): ChartCard mounts it over a readout card's
// plot. It owns the column being read, so a pointer moving across the plot re-renders this row and
// nothing else — never the card, never the chart. The card feeds it through the handle: the engine's
// axis pointer, its legend events, and the keys and pointers that land on the plot.

/** What ChartCard drives the readout with. */
export interface ReadoutHandle {
  /** The category under the engine's axis pointer; null when the pointer has left the plot. */
  axis: (column: number | null) => void
  /** echarts' name → shown map from a legendselectchanged, as EChart hands it on. */
  legend: (selected: Record<string, boolean>) => void
  /** A key on the plot. True when the readout took it (the card then keeps it from the page). */
  key: (event: KeyboardEvent) => boolean
  /** The plot lost the focus. */
  blur: () => void
  /** A pointer went down on the plot: a finger's column stays when it lifts. */
  pointerDown: (pointerType: string) => void
}

export interface ChartReadoutProps {
  spec: ReadoutSpec
  /** The legend selection the option itself carries (a page's mirrored picks, a builder's default). */
  optionSelected?: Record<string, boolean>
  /** The column the readout rests on: the page's selected month, or null for the latest. */
  rest: number | null
  /** The categories the plot shows (a zoomed chart shows a window of them); null for all. */
  window: ZoomWindow | null
  /** Shows or hides a series, through the engine's own legend action. */
  onToggle: (name: string) => void
  /** Marks a column on the plot (the band), or clears it with null — for keyboard moves. */
  onMark: (column: number | null) => void
  /** The plot, so a tap anywhere else can let a finger's column go. */
  plotRef: { current: HTMLElement | null }
  /** The card's title, for the legend group's name. */
  title: string
  /** Appearance › Chart patterns: the swatches wear their series' textures. */
  patterns: boolean
  handleRef: Ref<ReadoutHandle>
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

export default function ChartReadout({ spec, optionSelected, rest, window, onToggle, onMark, plotRef, title, patterns, handleRef }: ChartReadoutProps) {
  const last = spec.categories.length - 1
  const low = clamp(window?.startValue ?? 0, 0, last)
  const high = clamp(window?.endValue ?? last, low, last)
  const restColumn = clamp(rest ?? last, low, high)
  const [column, setColumn] = useState<number | null>(null)
  // echarts' own map from the last legend click. EChart lays it under the option's selection at every
  // repaint, and the option's own picks win — so the readout reads the two the same way.
  const [fromEvents, setFromEvents] = useState<Record<string, boolean>>({})
  // Spoken on keyboard moves only: a live region fed by every pointer move would talk over the reader.
  const [announcement, setAnnouncement] = useState('')
  // A finger's column stays where it lifted (touch has no "pointer left"); a tap elsewhere lets it go.
  const [held, setHeld] = useState(false)
  const touchRef = useRef(false)
  const selected = { ...fromEvents, ...optionSelected }
  const shown = column ?? restColumn
  const reading = readoutAt(spec, shown, selected)
  const columnRef = useRef(shown)
  const movedRef = useRef(false)
  const boundsRef = useRef({ low, high })
  useEffect(() => {
    columnRef.current = shown
    movedRef.current = column !== null
    boundsRef.current = { low, high }
  })

  const say = (index: number) => {
    const at = readoutAt(spec, index, selected)
    const values = at.rows.filter((row) => row.value !== null).map((row) => `${row.name} ${row.value}${row.share ? `, ${row.share}` : ''}`)
    setAnnouncement([at.head, at.total ? `${at.total.label} ${at.total.value}` : null, ...values].filter(Boolean).join('. '))
  }

  useImperativeHandle(handleRef, () => ({
    axis(next) {
      if (next === null) {
        // The pointer left the plot: back to rest — unless a finger put the column there.
        if (!touchRef.current) setColumn(null)
        return
      }
      if (touchRef.current) setHeld(true)
      setColumn(next)
    },
    legend(next) {
      setFromEvents({ ...next })
    },
    key(event) {
      const { low: from, high: to } = boundsRef.current
      const current = columnRef.current
      const moves: Record<string, number> = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: from, End: to }
      if (event.key in moves) {
        const next = clamp(moves[event.key], from, to)
        setColumn(next)
        onMark(next)
        say(next)
        return true
      }
      if (event.key === 'Escape' && movedRef.current) {
        setColumn(null)
        onMark(null)
        setAnnouncement('')
        return true
      }
      return false
    },
    blur() {
      setColumn(null)
      onMark(null)
    },
    pointerDown(pointerType) {
      touchRef.current = pointerType === 'touch'
    },
  }))

  // The card's onMark is a fresh function each render; the listener reads the latest through a ref.
  const onMarkRef = useRef(onMark)
  useEffect(() => {
    onMarkRef.current = onMark
  })
  useEffect(() => {
    if (!held) return
    const letGo = (event: PointerEvent) => {
      if (plotRef.current?.contains(event.target as Node)) return
      touchRef.current = false
      setHeld(false)
      setColumn(null)
      onMarkRef.current(null)
    }
    document.addEventListener('pointerdown', letGo)
    return () => document.removeEventListener('pointerdown', letGo)
  }, [held, plotRef])

  const atRest = column === null
  const widths = spec.widths
  const style = {
    '--readout-head': `${widths.head}ch`,
    '--readout-note': `${widths.note}ch`,
    '--readout-name': `${widths.name}ch`,
    '--readout-value': `${widths.value}ch`,
    '--readout-share': `${widths.share}ch`,
    '--readout-total': `${widths.total}ch`,
  } as CSSProperties
  const totalLabel = reading.total?.label ?? spec.tooltip.totalLabel
  return (
    <div className="chart-readout" style={style} data-at-rest={atRest || undefined}>
      <div className="chart-readout-head">
        <span className="chart-readout-month">{reading.head}</span>
        <span className="chart-readout-tag" data-blank={!atRest || undefined}>{rest === null ? 'latest' : 'selected'}</span>
        {widths.total > 0 && (
          <span className="chart-readout-total">
            <span data-blank={reading.total === null || undefined}>{typeof totalLabel === 'string' ? totalLabel : 'Total'}</span>
            <b className="chart-readout-figure">{reading.total?.value ?? reading.absent ?? ''}</b>
          </span>
        )}
        {widths.note > 0 && <span className="chart-readout-note">{reading.note ?? ''}</span>}
      </div>
      <div className="chart-readout-items" role="group" aria-label={`${title} legend`}>
        {spec.items.map((item, index) => {
          const row = reading.rows[index]
          const cells = (
            <>
              <i
                className={`chart-readout-swatch is-${item.shape}`}
                // The colour alone, so a texture laid over it (chartReadout.css) is not reset.
                style={{ backgroundColor: item.paint }}
                data-decal={patterns && item.decal !== null ? item.decal : undefined}
                aria-hidden="true"
              />
              <span className="chart-readout-name">{row.name}</span>
              <b className="chart-readout-figure">{item.kind === 'note' ? '' : row.value ?? '—'}</b>
              <span className="chart-readout-share">{row.share ?? ''}</span>
            </>
          )
          // A series the canvas legend leaves out reads here too, but has no toggle to offer.
          if (!item.inLegend) return <div key={item.name} className="chart-readout-item" data-kind={item.kind}>{cells}</div>
          return (
            <button
              key={item.name}
              type="button"
              className="chart-readout-item"
              data-kind={item.kind}
              data-off={row.off || undefined}
              aria-pressed={!row.off}
              title={`${row.off ? 'Show' : 'Hide'} ${item.name}`}
              onClick={() => onToggle(item.name)}
            >
              {cells}
            </button>
          )
        })}
      </div>
      {spec.hasNotes && <p className="chart-readout-annotation" title={reading.annotations.join(' · ') || undefined}>{reading.annotations.join(' · ')}</p>}
      <span className="visually-hidden" aria-live="polite">{announcement}</span>
    </div>
  )
}
