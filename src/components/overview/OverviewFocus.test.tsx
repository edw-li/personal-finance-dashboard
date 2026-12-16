import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EASE_OUT, MOTION_MS } from '../../theme/motion'
import OverviewFocus from './OverviewFocus'
import type { OverviewChart } from './OverviewFocus'

const CHARTS: OverviewChart[] = ['net_worth', 'performance', 'spending', 'money_flow']
const focus = (active: OverviewChart, charts = CHARTS) => (
  <OverviewFocus charts={charts} active={active} onSelect={() => {}} showAll={false} onToggle={() => {}} flowFailed={false}>
    <p>{active}</p>
  </OverviewFocus>
)

describe('OverviewFocus: the chart under the switcher follows it', () => {
  // jsdom has no Element.animate; the component guards on its presence, so the tests install one.
  const animate = vi.fn()
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'animate', { value: animate, configurable: true, writable: true })
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  })
  afterEach(() => {
    cleanup()
    Reflect.deleteProperty(HTMLElement.prototype, 'animate')
    animate.mockClear()
    vi.unstubAllGlobals()
  })
  const sides = () => animate.mock.calls.map(([frames]) => (frames as Keyframe[])[0].translate)

  it('does not fade the chart the page arrived on', () => {
    render(focus('net_worth'))
    expect(animate).not.toHaveBeenCalled()
  })

  it('brings the next chart in from the side its tab is on, over the cross-fade beat', () => {
    const { rerender } = render(focus('net_worth'))
    rerender(focus('spending')) // to the right of Net worth
    rerender(focus('performance')) // back to the left of Spending
    rerender(focus('money_flow'))
    expect(sides()).toEqual(['12px 0', '-12px 0', '12px 0'])
    const [frames, timing] = animate.mock.calls[0] as [Keyframe[], KeyframeAnimationOptions]
    expect(frames).toEqual([{ opacity: 0, translate: '12px 0' }, { opacity: 1, translate: 'none' }])
    // The tab panels' own fade, token for token (LocalSectionPanel).
    expect(timing).toEqual({ duration: MOTION_MS.xfade, easing: EASE_OUT, fill: 'backwards' })
    // On the panel that holds the chart, never on the switcher above it.
    expect(animate.mock.instances[0]).toBe(document.querySelector('.overview-focus'))
  })

  it('fades only when the chart changes, not on every render', () => {
    const { rerender } = render(focus('net_worth'))
    rerender(focus('net_worth', [...CHARTS])) // a new array, the same chart
    rerender(focus('net_worth'))
    expect(animate).not.toHaveBeenCalled()
  })

  it('cuts under reduced motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
    const { rerender } = render(focus('net_worth'))
    rerender(focus('spending'))
    expect(animate).not.toHaveBeenCalled()
  })
})
