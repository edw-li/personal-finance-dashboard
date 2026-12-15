import { useEffect, useRef, useState } from 'react'
import type { EChartsInstance } from './EChart'

type Mark = { seriesIndex: number; dataIndex?: number | number[]; dataType?: 'node' }
type Preview<Key> = { scope: unknown; key: Key; mark?: Mark }

/** A transient preview between a chart and its text. Hover can temporarily override
 * keyboard focus. Neither changes the chart selection, zoom or legend. */
export function useChartLink<Key extends string | number>(scope: unknown) {
  const instanceRef = useRef<EChartsInstance | null>(null)
  const [hover, setHover] = useState<Preview<Key> | null>(null)
  const [focus, setFocus] = useState<Preview<Key> | null>(null)
  const preview = hover && hover.scope === scope ? hover : focus?.scope === scope ? focus : null
  const mark = preview?.mark

  useEffect(() => {
    const chart = instanceRef.current
    if (!chart || !mark || chart.isDisposed?.()) return
    chart.dispatchAction({ type: 'highlight', escapeConnect: true, ...mark })
    return () => {
      if (!chart.isDisposed?.()) chart.dispatchAction({ type: 'downplay', escapeConnect: true, ...mark })
    }
  }, [mark])

  const active = preview?.key ?? null
  function row(key: Key, target?: Mark) {
    const item = { scope, key, mark: target }
    return {
      'data-related': active === key || undefined,
      onMouseEnter: () => setHover(item),
      onMouseLeave: () => setHover(null),
      onFocus: () => setFocus(item),
      onBlur: () => setFocus(null),
    }
  }
  function fromChart(key: Key | undefined, target?: Mark) {
    setHover(key === undefined ? null : { key, scope, mark: target })
  }
  return { instanceRef, row, active, fromChart, clearChart: () => setHover(null) }
}

export type ChartLink<Key extends string | number> = ReturnType<typeof useChartLink<Key>>
