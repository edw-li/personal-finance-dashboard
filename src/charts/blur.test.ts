import { describe, expect, it } from 'vitest'
import type { EChartsOption } from './echarts'
import { BLUR_KEEP, easeBlur } from './blur'

const seriesOf = (option: EChartsOption) => (option as { series: Record<string, unknown>[] }).series

describe('easeBlur — the fade other series take while one holds the focus', () => {
  it('keeps half, not the engine default tenth', () => {
    expect(BLUR_KEEP).toBe(0.5)
  })

  it("states every series' blur at half its own opacity, focused or not", () => {
    const option = easeBlur({
      series: [
        { type: 'bar', data: [1, 2], emphasis: { focus: 'series' } },
        { type: 'line', data: [1, 2] },
        { type: 'line', data: [1, 2], lineStyle: { width: 1, opacity: 0.8 }, areaStyle: { opacity: 0.5 } },
      ],
    } as EChartsOption)
    const [bar, line, area] = seriesOf(option)
    expect(bar.blur).toEqual({ itemStyle: { opacity: 0.5 }, lineStyle: { opacity: 0.5 } })
    expect(line.blur).toEqual({ itemStyle: { opacity: 0.5 }, lineStyle: { opacity: 0.5 } })
    // An area fades from its own wash, never up to a brighter one; a default area fill is 0.7.
    expect(area.blur).toEqual({ itemStyle: { opacity: 0.5 }, lineStyle: { opacity: 0.4 }, areaStyle: { opacity: 0.25 } })
    expect(seriesOf(easeBlur({ series: [{ type: 'line', areaStyle: {} }] } as EChartsOption))[0].blur)
      .toMatchObject({ areaStyle: { opacity: 0.35 } })
  })

  it("leaves a series' own blur opacity alone and keeps the rest of its blur", () => {
    const [one] = seriesOf(easeBlur({
      series: [{ type: 'bar', blur: { itemStyle: { opacity: 0.9, color: '#123456' }, label: { show: false } } }],
    } as EChartsOption))
    expect(one.blur).toEqual({ itemStyle: { opacity: 0.9, color: '#123456' }, lineStyle: { opacity: 0.5 }, label: { show: false } })
  })

  it("fades a data item that carries its own opacity from that opacity, and leaves plain data as it was", () => {
    const plain = [1, 2, 3]
    const [withItems, withPlain] = seriesOf(easeBlur({
      series: [
        { type: 'bar', data: [5, { value: 6, itemStyle: { opacity: 0.4 } }, { value: 7 }] },
        { type: 'bar', data: plain },
      ],
    } as EChartsOption))
    const items = withItems.data as unknown[]
    expect(items[0]).toBe(5)
    expect(items[1]).toEqual({ value: 6, itemStyle: { opacity: 0.4 }, blur: { itemStyle: { opacity: 0.2 } } })
    expect(items[2]).toEqual({ value: 7 })
    expect(withPlain.data).toBe(plain)
  })

  it('passes an option without series through untouched', () => {
    const bare = { title: { text: 'x' } } as EChartsOption
    expect(easeBlur(bare)).toBe(bare)
  })
})
