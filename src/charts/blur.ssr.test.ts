// @vitest-environment node
// The eased fade, asked of the real engine (motion.ssr.test.ts's means: SSR mode builds the real
// models and elements without a canvas). Highlighting one series blurs the others; this reads the
// opacity echarts actually puts on them, with and without easeBlur.
import { describe, expect, it } from 'vitest'
import { SVGRenderer } from 'echarts/renderers'
import { echarts } from './echarts'
import type { EChartsOption } from './echarts'
import { easeBlur } from './blur'
import { SANKEY_MARKS } from './sankey'

echarts.use([SVGRenderer])

interface El { style: { opacity?: number }; currentStates?: string[] }
interface Drawn {
  getData(): { getItemGraphicEl(index: number): El | undefined }
}

const OPTION = {
  animation: false,
  xAxis: { type: 'category', data: ['a', 'b'] },
  yAxis: { type: 'value' },
  series: [
    { type: 'bar', stack: 's', data: [1, 2], emphasis: { focus: 'series' } },
    { type: 'bar', stack: 's', data: [3, { value: 4, itemStyle: { opacity: 0.6 } }], emphasis: { focus: 'series' } },
    { type: 'line', data: [2, 3], areaStyle: { opacity: 0.5 }, emphasis: { focus: 'series' } },
  ],
} as unknown as EChartsOption

/** The opacity each named element is drawn at while series 0 holds the focus. */
function blurred(option: EChartsOption) {
  const chart = echarts.init(null, 'finance', { ssr: true, renderer: 'svg', width: 400, height: 300 })
  try {
    chart.setOption(option, { notMerge: true })
    chart.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex: 0 })
    // The engine only flags the states here and applies them on its next frame; run that frame now.
    ;(chart as unknown as { _onframe(): void })._onframe()
    const model = (chart as unknown as { getModel(): { getSeriesByIndex(i: number): Drawn } }).getModel()
    const view = (chart as unknown as { getViewOfSeriesModel(s: unknown): { group: { traverse(cb: (el: El & { type: string }) => void): void } } })
      .getViewOfSeriesModel(model.getSeriesByIndex(2))
    // LineView draws the line as an 'ec-polyline' and its area as an 'ec-polygon'.
    const shapes: Record<string, number | undefined> = {}
    view.group.traverse((el) => { if (el.type === 'ec-polyline' || el.type === 'ec-polygon') shapes[el.type] = el.style.opacity })
    return {
      bar: model.getSeriesByIndex(1).getData().getItemGraphicEl(0)?.style.opacity,
      fadedBar: model.getSeriesByIndex(1).getData().getItemGraphicEl(1)?.style.opacity,
      line: shapes['ec-polyline'],
      area: shapes['ec-polygon'],
    }
  } finally {
    chart.dispose()
  }
}

describe('the eased fade against the real engine', () => {
  it("echarts' own blur keeps a tenth — the near-black this replaces", () => {
    expect(blurred(OPTION).bar).toBeCloseTo(0.1)
  })

  it('keeps half of every other series: bars, a faded item, a line and its area', () => {
    const drawn = blurred(easeBlur(OPTION))
    expect(drawn.bar).toBeCloseTo(0.5)
    expect(drawn.fadedBar).toBeCloseTo(0.3)
    expect(drawn.line).toBeCloseTo(0.5)
    expect(drawn.area).toBeCloseTo(0.25)
  })

  it("fades a sankey's unrelated flows to half of their own 0.3, and its nodes to half", () => {
    const option = easeBlur({
      animation: false,
      series: [{
        ...SANKEY_MARKS,
        data: [{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }],
        links: [{ source: 'a', target: 'b', value: 2 }, { source: 'c', target: 'd', value: 1 }],
      }],
    } as unknown as EChartsOption)
    const chart = echarts.init(null, 'finance', { ssr: true, renderer: 'svg', width: 400, height: 300 })
    try {
      chart.setOption(option, { notMerge: true })
      chart.dispatchAction({ type: 'highlight', seriesIndex: 0, dataType: 'node', dataIndex: 0 })
      ;(chart as unknown as { _onframe(): void })._onframe()
      const series = (chart as unknown as { getModel(): { getSeriesByIndex(i: number): { getData(type?: string): Drawn['getData'] extends () => infer D ? D : never } } })
        .getModel().getSeriesByIndex(0)
      expect(series.getData('node').getItemGraphicEl(2)?.style.opacity).toBeCloseTo(0.5)
      expect(series.getData('edge').getItemGraphicEl(1)?.style.opacity).toBeCloseTo(0.15)
    } finally {
      chart.dispose()
    }
  })
})
