// @vitest-environment node
// The readout's two dependencies on the engine, asked of the real one (motion.ssr.test.ts's means):
// a legend it does not draw still holds the selection and answers the toggle the readout dispatches,
// and the axis pointer reports the category under it — the column the readout reads.
import { describe, expect, it } from 'vitest'
import { SVGRenderer } from 'echarts/renderers'
import { echarts } from './echarts'
import type { EChartsOption } from './echarts'
import { BAR_MARKS, grid, monthAxis } from './grammar'
import { legendFor } from './legend'
import { readoutPlotOption, readoutSpec } from './readout'
import { axisTooltip } from './tooltip'

echarts.use([SVGRenderer])

const OPTION = {
  animation: false,
  grid: grid(),
  legend: legendFor(2),
  tooltip: axisTooltip({ groups: ['Rent', 'Food'], shareOf: true, pointer: 'shadow' }),
  xAxis: monthAxis(['Jun 2026', 'Jul 2026', 'Aug 2026'], { gap: true }),
  yAxis: { type: 'value' },
  series: [
    { ...BAR_MARKS, type: 'bar', stack: 's', name: 'Rent', data: [10, 20, 30] },
    { ...BAR_MARKS, type: 'bar', stack: 's', name: 'Food', data: [5, 6, 7] },
  ],
} as unknown as EChartsOption

function drawn() {
  const spec = readoutSpec(OPTION)
  if (spec === null) throw new Error('no readout')
  const chart = echarts.init(null, 'finance', { ssr: true, renderer: 'svg', width: 600, height: 300 })
  chart.setOption(readoutPlotOption(OPTION, spec, { patterns: false }), { notMerge: true })
  return chart
}

describe('a readout card against the real engine', () => {
  it('keeps a hidden canvas legend that still answers legendToggleSelect, with the event EChart mirrors', () => {
    const chart = drawn()
    try {
      const events: Record<string, boolean>[] = []
      chart.on('legendselectchanged', (params) => { events.push({ ...(params as { selected: Record<string, boolean> }).selected }) })
      chart.dispatchAction({ type: 'legendToggleSelect', name: 'Food' })
      expect(events).toEqual([{ Rent: true, Food: false }])
      const legend = (chart.getOption() as { legend: { show: boolean; selected: Record<string, boolean> }[] }).legend[0]
      expect(legend.show).toBe(false)
      expect(legend.selected).toMatchObject({ Food: false })
      // The hidden component draws nothing: no legend text in the picture.
      expect(chart.renderToSVGString()).not.toContain('>Food<')
    } finally {
      chart.dispose()
    }
  })

  it('reports the category under the axis pointer as its index, and nothing once it is hidden', () => {
    const chart = drawn()
    try {
      const seen: unknown[] = []
      chart.on('updateAxisPointer', (params) => {
        const axes = (params as { axesInfo?: { axisDim?: string; value?: unknown }[] }).axesInfo ?? []
        seen.push(axes.find((a) => a.axisDim === 'x')?.value ?? null)
      })
      // What the tooltip asks of the axis pointer as a pointer moves, or a showTip lands, in a browser
      // (SSR has no tooltip view to ask it): the pointer at the third column, then gone.
      const x = chart.convertToPixel({ xAxisIndex: 0 }, 2) as number
      chart.dispatchAction({ type: 'updateAxisPointer', x, y: chart.getHeight() / 2, currTrigger: 'mousemove' })
      chart.dispatchAction({ type: 'updateAxisPointer', currTrigger: 'leave' })
      expect(seen[0]).toBe(2)
      expect(seen.at(-1)).toBeNull()
    } finally {
      chart.dispose()
    }
  })
})
