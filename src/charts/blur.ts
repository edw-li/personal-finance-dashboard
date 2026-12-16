// How far the other series fade while the reader points at one (chart spec §9's series focus).
// echarts' own blur keeps a tenth of an element's opacity, which takes the very series the reader
// is comparing against almost to black; this keeps half. One rule for every chart that dims —
// stacked bars, lines, stacked areas, a sankey's adjacency — applied by EChart to the finished
// option, so no builder spells a blur of its own. Depends on: charts/echarts.ts (types only).
import type { EChartsOption } from './echarts'

/** The share of its own opacity an element keeps while another series holds the focus. */
export const BLUR_KEEP = 0.5

// The opacity echarts draws each style at when the option names none: an area's fill is 0.7
// (LineView's polygon default), everything else is opaque.
const DRAWN_AT = { itemStyle: 1, lineStyle: 1, areaStyle: 0.7 } as const
type StyleKey = keyof typeof DRAWN_AT

type Styled = Partial<Record<StyleKey, { opacity?: unknown } | undefined>> & {
  blur?: Partial<Record<StyleKey, { opacity?: unknown } & Record<string, unknown>>> & Record<string, unknown>
}

const opacityOf = (style: { opacity?: unknown } | undefined, fallback: number): number =>
  typeof style?.opacity === 'number' ? style.opacity : fallback

/** The blur state for one series or data item: each style it draws, at BLUR_KEEP of its own
 *  opacity — an explicit blur opacity already on it wins. `keys` are the styles to state; a
 *  data item states only the ones it overrides, since the rest inherit the series' blur. */
function eased(one: Styled, keys: readonly StyleKey[]): Styled['blur'] {
  const blur = { ...one.blur }
  for (const key of keys) {
    if (typeof blur[key]?.opacity === 'number') continue
    blur[key] = { ...blur[key], opacity: opacityOf(one[key], DRAWN_AT[key]) * BLUR_KEEP }
  }
  return blur
}

// A data item's own opacity (a dividend bar still to be paid, say) would otherwise sit under the
// series' blur and show the item BRIGHTER while it is meant to fade.
function easeItem(item: unknown): unknown {
  if (item === null || typeof item !== 'object' || Array.isArray(item)) return item
  const styled = item as Styled
  const own = (Object.keys(DRAWN_AT) as StyleKey[]).filter((key) => typeof styled[key]?.opacity === 'number')
  return own.length === 0 ? item : { ...styled, blur: eased(styled, own) }
}

/** Every series of `option` with its blur eased to BLUR_KEEP. Series that never take the focus
 *  still need it: hovering one series blurs every other series on its axes, focused or not. */
export function easeBlur(option: EChartsOption): EChartsOption {
  const series = (option as { series?: unknown }).series
  if (series === undefined) return option
  const ease = (one: unknown): unknown => {
    if (one === null || typeof one !== 'object') return one
    const styled = one as Styled & { areaStyle?: unknown; data?: unknown }
    // Only a series that draws an area has an area to fade.
    const keys: StyleKey[] = styled.areaStyle === undefined ? ['itemStyle', 'lineStyle'] : ['itemStyle', 'lineStyle', 'areaStyle']
    const data = Array.isArray(styled.data) && styled.data.some((item) => easeItem(item) !== item)
      ? styled.data.map(easeItem)
      : styled.data
    return { ...styled, blur: eased(styled, keys), ...(data === styled.data ? {} : { data }) }
  }
  return { ...option, series: Array.isArray(series) ? series.map(ease) : ease(series) } as EChartsOption
}
